"use strict";

const REPLAY_MINUTE = "2026-11-30T10:42";
const REVIEW_VERSION = "0.1.2";
const COVERED_DATES = new Set(["2026-11-27", "2026-11-30"]);
const EXAMPLE = [
  { symbol: "DEMO.SZ", when: "2026-11-27T10:30", price: 12.35, quantity: 400 },
  { symbol: "DEMO.SZ", when: "2026-11-30T09:35", price: 12.35, quantity: 600 },
];

function replay(lots, symbol, action) {
  const selected = lots.filter(lot => lot.symbol === symbol && lot.when <= REPLAY_MINUTE);
  const total = selected.reduce((sum, lot) => sum + lot.quantity, 0);
  if (!total) return null;
  const covered = selected.every(lot => COVERED_DATES.has(lot.when.slice(0, 10)));
  const sellable = covered ? selected.filter(lot => lot.when < "2026-11-30")
    .reduce((sum, lot) => sum + lot.quantity, 0) : null;
  const pct = action === "exit" ? 100 : 25;
  const target = Math.floor(total * pct / 100);
  return { total, sellable, pct, target,
    suggested: action === "exit" ? 0 : sellable === null ? null : Math.min(target, sellable) };
}

function reviewRecord(note, scenario, savedAt) {
  const text = String(note).trim();
  if (!text || text.length > 500) throw new Error("请填写 1 至 500 字的意见。");
  return {
    project: "sot", version: REVIEW_VERSION, saved_at: savedAt,
    scenario: ["reduce", "exit"].includes(scenario) ? scenario : null, note: text,
  };
}

function start() {
  const get = id => document.getElementById(id);
  const form = get("entry");
  const lots = [];
  let scenario = null;
  function text(parent, tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  }
  function resetSignal() {
    scenario = null;
    get("signal").textContent = lots.length ? "选择一个场景重新回放。" : "先登记成交或载入示例。";
  }
  function render(focusRow = null) {
    const previous = get("symbols").value;
    get("symbols").replaceChildren();
    get("lots").replaceChildren();
    const symbols = [...new Set(lots.map(lot => lot.symbol))];
    for (const symbol of symbols) {
      const option = text(get("symbols"), "option", symbol);
      option.value = symbol;
    }
    if (symbols.includes(previous)) get("symbols").value = previous;
    if (!symbols.length) text(get("symbols"), "option", "无登记").value = "";
    const deleteButtons = [];
    for (const [index, lot] of lots.entries()) {
      const row = text(get("lots"), "tr", "");
      for (const value of [lot.symbol, lot.when.replace("T", " "), lot.price.toFixed(2), lot.quantity]) {
        text(row, "td", value);
      }
      const button = text(text(row, "td", ""), "button", "删除");
      button.type = "button";
      button.className = "delete-lot";
      button.setAttribute("aria-label", `删除第 ${index + 1} 笔：${lot.symbol}，${lot.quantity} 股`);
      button.addEventListener("click", () => {
        lots.splice(index, 1);
        render(index);
        resetSignal();
        get("entry-status").textContent = `已删除 ${lot.symbol} 的 ${lot.quantity} 股批次。`;
      });
      deleteButtons.push(button);
    }
    if (focusRow !== null) {
      (deleteButtons[Math.min(focusRow, deleteButtons.length - 1)] ?? form.elements.symbol).focus();
    }
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    const entry = Object.fromEntries(new FormData(form));
    entry.symbol = entry.symbol.toUpperCase().trim();
    entry.quantity = Number(entry.quantity);
    entry.price = Number(entry.price);
    lots.push(entry);
    render();
    get("symbols").value = entry.symbol;
    get("entry-status").textContent = "模拟成交已登记。";
    resetSignal();
  });
  get("sample").addEventListener("click", () => {
    lots.splice(0, lots.length, ...EXAMPLE);
    render();
    get("entry-status").textContent = "已载入示例。";
    resetSignal();
  });
  get("symbols").addEventListener("change", resetSignal);
  for (const action of ["reduce", "exit"]) {
    get(action).addEventListener("click", () => {
      const symbol = get("symbols").value;
      const result = replay(lots, symbol, action);
      const output = get("signal");
      output.replaceChildren();
      if (!result) {
        scenario = null;
        output.textContent = "回放时点没有该证券的模拟持仓。";
        return;
      }
      scenario = action;
      text(output, "strong", symbol + (action === "exit" ? " · 退出风险" : " · 建议减仓"));
      text(output, "p", action === "exit" ? "模拟价触及止损，盘口无有效买盘，剩余风险保留。"
        : "模拟价 12.03 元跌破结构低点 12.08 元，板块同期走弱。");
      text(output, "p", `计划 ${result.pct}% × 总持仓 ${result.total} 股 = ${result.target} 股。`);
      text(output, "p", `估算可卖 ${result.sellable ?? "待核对"} · 建议数量 ${result.suggested ?? "待核对"}。`);
    });
  }
  get("feedback").addEventListener("submit", event => {
    event.preventDefault();
    const status = get("feedback-status");
    try {
      const record = reviewRecord(new FormData(event.currentTarget).get("note"),
                                  scenario, new Date().toISOString());
      const file = new Blob([JSON.stringify(record, null, 2) + "\n"], { type: "application/json" });
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = "sot-review.json";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = "已请求下载意见文件。";
    } catch (error) {
      status.textContent = error.message;
    }
  });
  render();
}

if (typeof document !== "undefined") start();
if (typeof module !== "undefined") module.exports = { replay, reviewRecord, EXAMPLE };
