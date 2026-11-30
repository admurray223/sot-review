"use strict";

const REPLAY_MINUTE = "2026-11-30T10:42";
const REVIEW_VERSION = "0.1.6";
const STORAGE_KEY = "sot-review:lots:v1";
const PUSH_KEY = "sot-review:pushes:v1";
const LOT_SIZE = 100;
const EVENTS = [
  { action: "reduce", at: REPLAY_MINUTE, title: "建议减仓",
    reasons: ["模拟价 12.03 元跌破结构低点 12.08 元", "板块同期走弱"] },
  { action: "exit", at: "2026-11-30T10:43", title: "退出风险",
    reasons: ["模拟价触及止损线", "盘口无有效买盘，剩余风险保留"] },
];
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
    lot.quantity <= 10000000 && lot.quantity % LOT_SIZE === 0 &&
    (lot.stop == null || (Number.isFinite(lot.stop) && lot.stop > 0 && lot.stop < lot.price));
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

function replay(lots, symbol, action, at = REPLAY_MINUTE) {
  const selected = lots.filter(lot => lot.symbol === symbol && lot.when <= at);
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

function generatePushes(lots, runId) {
  const symbols = [...new Set(lots.map(lot => lot.symbol))];
  return EVENTS.flatMap(event => symbols.flatMap(symbol => {
    const sizing = replay(lots, symbol, event.action, event.at);
    if (!sizing || (event.action === "reduce" && sizing.suggested === 0)) return [];
    return [{ ...event, ...sizing, symbol, id: `${runId}-${symbol}-${event.action}` }];
  }));
}

function feishuPreview(push) {
  const status = push.action === "exit" ? "无有效买盘"
    : push.sellable === null ? "可卖数量待核对" : "已按可卖上限与整手规则计算";
  return [
    `【模拟】${push.symbol} · ${push.title}`,
    `触发时间：${push.at.replace("T", " ")}（北京时间）`,
    "卖出理由：",
    ...push.reasons.map((reason, index) => `${index + 1}. ${reason}`),
    `目标比例：决策时总持仓的 ${push.pct}%`,
    `可卖状态：${status}`,
    `事件编号：${push.id}`,
  ].join("\n");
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
  let pushes = [];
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
    get("signal").textContent = pushes.length ? "选择股票代码后点「查看」。" : "该评审台尚无模拟推送记录。";
  }
  function readPushes() {
    const saved = JSON.parse(window.localStorage.getItem(PUSH_KEY) ?? "[]");
    if (!Array.isArray(saved) || !saved.every(push => typeof push?.symbol === "string" &&
        typeof push.at === "string" && Array.isArray(push.reasons))) {
      throw new Error("推送记录格式异常。");
    }
    return saved;
  }
  function renderPushPicker() {
    const selector = get("symbols");
    const previous = selector.value;
    selector.replaceChildren();
    const symbols = [...new Set(pushes.map(push => push.symbol))].sort();
    if (!symbols.length) text(selector, "option", "暂无卖点推送").value = "";
    for (const symbol of symbols) text(selector, "option", symbol).value = symbol;
    if (symbols.includes(previous)) selector.value = previous;
    get("view-signal").disabled = !symbols.length;
    resetSignal();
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
    get("lots").replaceChildren();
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
      if (!lot.id.startsWith("sample-")) {
        const cell = text(row, "td", "");
        const input = text(cell, "input", "");
        input.type = "number";
        input.step = "0.01";
        input.min = "0.01";
        input.value = lot.stop ?? "";
        input.placeholder = "选填";
        input.setAttribute("aria-label", `第 ${index + 1} 笔止损价`);
        const save = text(cell, "button", "保存");
        save.type = "button";
        save.className = "secondary";
        cell.className = "stop-editor";
        save.addEventListener("click", () => {
          const stop = input.value === "" ? null : Number(input.value);
          if (!validLot({ ...lot, stop })) {
            get("entry-status").textContent = "止损价须大于零且低于买入价。";
            return;
          }
          changeLots(records => records.map(record => record.id === lot.id ? { ...record, stop } : record),
                     "已更新止损价。");
        });
      } else {
        text(row, "td", "演示批次");
      }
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
    entry.stop = entry.stop ? Number(entry.stop) : null;
    entry.id = "lot-" + Array.from(window.crypto.getRandomValues(new Uint8Array(16)),
                                   value => value.toString(16).padStart(2, "0")).join("");
    if (!validLot(entry)) {
      get("entry-status").textContent = "请检查输入。股数为 100 的整数倍，止损价须低于成交价。";
      return;
    }
    changeLots(records => [...records, entry], "模拟成交已登记并保存在当前浏览器。");
  });
  get("sample").addEventListener("click", () => {
    changeLots(addSample, "已添加示例，原有批次已保留。");
  });
  get("symbols").addEventListener("change", resetSignal);
  get("view-signal").addEventListener("click", () => {
    const records = pushes.filter(push => push.symbol === get("symbols").value);
    const output = get("signal");
    if (!records.length) { resetSignal(); return; }
    output.replaceChildren();
    scenario = records[0].action;
    for (const push of records) {
      const card = document.createElement("article");
      output.append(card);
      text(card, "strong", `${push.symbol} · ${push.title} · ${push.at.replace("T", " ")}`);
      text(card, "p", `卖出理由：${push.reasons.join("；")}。`);
      const shares = push.suggested === null ? "待核对" : `${push.suggested} 股`;
      const sellable = push.sellable === null ? "待核对" : `${push.sellable} 股`;
      text(card, "p", `触发时估算可卖 ${sellable} · 建议数量 ${shares}。`);
      const preview = document.createElement("details");
      card.append(preview);
      text(preview, "summary", "查看飞书消息预览");
      text(preview, "pre", feishuPreview(push));
    }
  });
  get("run-replay").addEventListener("click", () => {
    const status = get("replay-status");
    try {
      const runId = window.crypto.getRandomValues(new Uint32Array(2)).join("-");
      const generated = generatePushes(ledger.read(), runId);
      if (!generated.length) {
        status.textContent = "回放时点没有符合条件的登记持仓。可添加示例后重试。";
        return;
      }
      const updated = [...generated.reverse(), ...readPushes()].slice(0, 100);
      const encoded = JSON.stringify(updated);
      window.localStorage.setItem(PUSH_KEY, encoded);
      if (window.localStorage.getItem(PUSH_KEY) !== encoded) throw new Error("推送记录保存失败。");
      pushes = updated;
      renderPushPicker();
      status.textContent = `已生成 ${generated.length} 条模拟推送，可按股票代码查看。`;
    } catch (error) {
      status.textContent = error.message || "模拟推送未能保存。";
    }
  });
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
      storageStatus(lots.length ? `已从此浏览器恢复 ${lots.length} 笔批次。`
        : "当前浏览器没有已保存的批次。有持仓备份时可从文件恢复。");
    } catch {
      get("entry-status").textContent = "浏览器中的批次无法读取。请检查当前浏览器的存储设置。";
      storageStatus("当前无法读取已保存的批次。", true);
    }
  }
  window.addEventListener("storage", event => {
    if (event.key === STORAGE_KEY || event.key === null) reloadLots();
    if (event.key === PUSH_KEY || event.key === null) reloadPushes();
  });
  function reloadPushes() {
    try {
      pushes = readPushes();
      renderPushPicker();
    } catch {
      get("signal").textContent = "当前无法读取模拟推送记录。";
    }
  }
  reloadLots();
  reloadPushes();
}

if (typeof document !== "undefined") start();
if (typeof module !== "undefined") {
  module.exports = { replay, reviewRecord, createLedger, addSample, backupRecord, readBackup, mergeBackup,
    generatePushes, feishuPreview, EXAMPLE };
}
