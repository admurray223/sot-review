"use strict";

const REPLAY_MINUTE = "2026-11-30T10:42";
const REVIEW_VERSION = "0.1.4";
const STORAGE_KEY = "sot-review:lots:v1";
const LOT_SIZE = 100;
const COVERED_DATES = new Set(["2026-11-27", "2026-11-30"]);
const EXAMPLE = [
  { id: "sample-old", symbol: "DEMO.SZ", when: "2026-11-27T10:30", price: 12.35, quantity: 400 },
  { id: "sample-new", symbol: "DEMO.SZ", when: "2026-11-30T09:35", price: 12.35, quantity: 600 },
];

function validLot(lot) {
  return !!lot && typeof lot.id === "string" && lot.id !== "" &&
    typeof lot.symbol === "string" && /^[A-Z0-9.]{1,12}$/.test(lot.symbol) &&
    typeof lot.when === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(lot.when) &&
    Number.isFinite(lot.price) && lot.price > 0 &&
    Number.isSafeInteger(lot.quantity) && lot.quantity > 0 &&
    lot.quantity <= 10000000 && lot.quantity % LOT_SIZE === 0;
}

function validLots(records) {
  return Array.isArray(records) && records.every(validLot) &&
    new Set(records.map(record => record.id)).size === records.length;
}

function backupRecord(lots) {
  if (!validLots(lots)) throw new Error("批次格式有误。");
  return { project: "sot-review", type: "holdings-backup", schema: 1, lots };
}

function readBackup(value) {
  let record;
  try { record = JSON.parse(value); } catch { throw new Error("备份不是有效的 JSON 文件。"); }
  if (record?.project !== "sot-review" || record.type !== "holdings-backup" ||
      record.schema !== 1 || !validLots(record.lots)) {
    throw new Error("这不是有效的 sot 持仓备份。");
  }
  return record.lots;
}

function mergeBackup(current, backup) {
  const ids = new Set(current.map(lot => lot.id));
  return [...current, ...backup.filter(lot => !ids.has(lot.id))];
}

function createLedger(storage) {
  function read() {
    const value = storage.getItem(STORAGE_KEY);
    if (value === null) return [];
    const records = JSON.parse(value);
    if (!validLots(records)) {
      throw new Error("保存的批次格式有误。");
    }
    return records;
  }
  return {
    read,
    update(change) {
      const updated = change(read());
      if (!validLots(updated)) throw new Error("批次格式有误。");
      const serialized = JSON.stringify(updated);
      storage.setItem(STORAGE_KEY, serialized);
      if (storage.getItem(STORAGE_KEY) !== serialized) {
        throw new Error("浏览器没有保留写入的批次。");
      }
      return updated;
    },
  };
}

function addSample(lots) {
  const ids = new Set(lots.map(lot => lot.id));
  return [...lots, ...EXAMPLE.filter(lot => !ids.has(lot.id))];
}

function replay(lots, symbol, action) {
  const selected = lots.filter(lot => lot.symbol === symbol && lot.when <= REPLAY_MINUTE);
  const total = selected.reduce((sum, lot) => sum + lot.quantity, 0);
  if (!total) return null;
  const covered = selected.every(lot => COVERED_DATES.has(lot.when.slice(0, 10)));
  const sellable = covered ? selected.filter(lot => lot.when < "2026-11-30")
    .reduce((sum, lot) => sum + lot.quantity, 0) : null;
  const pct = action === "exit" ? 100 : 25;
  const limit = sellable === null ? null : Math.min(total * pct / 100, sellable);
  const suggested = action === "exit" ? 0 : limit === null ? null : Math.floor(limit / LOT_SIZE) * LOT_SIZE;
  return { total, sellable, pct, suggested };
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
  let lots = [];
  const ledger = createLedger({
    getItem: key => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
  });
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
  function storageStatus(message, failed = false) {
    const status = get("storage-status");
    status.textContent = message;
    status.classList.toggle("storage-problem", failed);
    get("backup-download").disabled = lots.length === 0;
  }
  function changeLots(change, message, focusRow) {
    try {
      lots = ledger.update(change);
    } catch {
      get("entry-status").textContent = "浏览器未能保存批次，本次更改未生效。";
      storageStatus("没有确认保存。若页面还有批次，请先下载备份。", true);
      return false;
    }
    render(focusRow);
    resetSignal();
    get("entry-status").textContent = message;
    storageStatus(`已核对浏览器保存的 ${lots.length} 笔批次。`);
    return true;
  }
  function downloadJson(record, name) {
    const file = new Blob([JSON.stringify(record, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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
        changeLots(records => records.filter(record => record.id !== lot.id),
                   `已删除 ${lot.symbol} 的 ${lot.quantity} 股批次。`, index);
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
    entry.id = "lot-" + Array.from(window.crypto.getRandomValues(new Uint8Array(16)),
                                   value => value.toString(16).padStart(2, "0")).join("");
    if (!validLot(entry)) {
      get("entry-status").textContent = "请检查证券代码、成交时间、价格和股数。股数为 100 的整数倍。";
      return;
    }
    if (changeLots(records => [...records, entry], "模拟成交已登记并保存在当前浏览器。")) {
      get("symbols").value = entry.symbol;
    }
  });
  get("sample").addEventListener("click", () => {
    if (changeLots(addSample, "已添加示例，原有批次已保留。")) {
      get("symbols").value = EXAMPLE[0].symbol;
    }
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
      text(output, "p", `目标比例 ${result.pct}% · 总持仓 ${result.total} 股。`);
      const shares = result.suggested === null ? "待核对" : `${result.suggested} 股`;
      const sellable = result.sellable === null ? "待核对" : `${result.sellable} 股`;
      text(output, "p", `估算可卖 ${sellable} · 建议数量 ${shares}。`);
      if (action === "reduce" && result.suggested === 0) {
        text(output, "p", "按可卖上限和整手规则计算，本次不足一手。");
      }
    });
  }
  get("backup-download").addEventListener("click", () => {
    if (!lots.length) return;
    downloadJson(backupRecord(lots), "sot-holdings-backup.json");
    get("backup-status").textContent = `已请求下载 ${lots.length} 笔模拟持仓的备份。`;
  });
  get("backup-file").addEventListener("change", async event => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const status = get("backup-status");
    try {
      if (file.size > 2000000) throw new Error("备份文件超过 2 MB。");
      const records = readBackup(await file.text());
      let added = 0;
      const saved = changeLots(current => {
        const merged = mergeBackup(current, records);
        added = merged.length - current.length;
        return merged;
      }, "已处理持仓备份。");
      status.textContent = saved ? `已恢复 ${added} 笔，当前共 ${lots.length} 笔。已有批次保留。`
        : "浏览器未能保存恢复的批次，请保留原备份文件。";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      input.value = "";
    }
  });
  get("feedback").addEventListener("submit", event => {
    event.preventDefault();
    const status = get("feedback-status");
    try {
      const record = reviewRecord(new FormData(event.currentTarget).get("note"),
                                  scenario, new Date().toISOString());
      downloadJson(record, "sot-review.json");
      status.textContent = "已请求下载意见文件。";
    } catch (error) {
      status.textContent = error.message;
    }
  });
  function reloadLots() {
    try {
      lots = ledger.read();
      render();
      resetSignal();
      storageStatus(lots.length ? `已从此浏览器恢复 ${lots.length} 笔批次。`
        : "当前浏览器没有已保存的批次。有持仓备份时可从文件恢复。");
    } catch {
      get("entry-status").textContent = "浏览器中的批次无法读取。请检查当前浏览器的存储设置。";
      storageStatus("当前无法读取已保存的批次。", true);
    }
  }
  window.addEventListener("storage", event => {
    if (event.key === STORAGE_KEY || event.key === null) reloadLots();
  });
  reloadLots();
}

if (typeof document !== "undefined") start();
if (typeof module !== "undefined") {
  module.exports = { replay, reviewRecord, createLedger, addSample, backupRecord, readBackup, mergeBackup, EXAMPLE };
}
