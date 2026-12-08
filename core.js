/* Shared validation and accounting rules. No browser dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KasaCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_CENTS = 1_000_000_000_000;
  const MAX_TOTAL = Number.MAX_SAFE_INTEGER;
  const MAX_FILE_BYTES = 1024 * 1024;
  const MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf', 'text/plain', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream']);
  function ensure(test, message) { if (!test) throw new Error(message); }
  function text(value, max, label, required = false) {
    ensure(typeof value === 'string' && value.length <= max && (!required || value.trim().length), `${label} geçersiz.`);
    return value;
  }
  function validId(value) { return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value); }
  function normalizeName(value) { return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR'); }
  function localDate(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '9999-12-31') return false;
    const date = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  function moneyParts(value, incomplete = false) {
    const input = String(value).trim();
    if (input.length > 64) return null;
    const decimal = incomplete ? '\\d{0,2}' : '\\d{1,2}';
    if (new RegExp(`^\\d{1,3}(?:\\.\\d{3})+(?:,${decimal})?$`).test(input)) {
      const comma = input.indexOf(',');
      return { input, whole: (comma < 0 ? input : input.slice(0, comma)).replace(/\./g, ''), fraction: comma < 0 ? '' : input.slice(comma + 1), decimal: comma };
    }
    if (new RegExp(`^\\d+(?:[.,]${decimal})?$`).test(input) || incomplete && /^[.,]\d{0,2}$/.test(input)) {
      const separator = input.search(/[.,]/);
      return { input, whole: separator < 0 ? input : input.slice(0, separator), fraction: separator < 0 ? '' : input.slice(separator + 1), decimal: separator };
    }
    return null;
  }
  function parseCents(value, allowZero = false) {
    const parts = moneyParts(value);
    ensure(parts, 'Tutarı en fazla iki ondalık basamakla yazın (ör. 1.250,50).');
    const { whole, fraction } = parts;
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    ensure(Number.isSafeInteger(cents) && cents >= (allowZero ? 0 : 1) && cents <= MAX_CENTS, 'Tutar 0,01–10.000.000.000 TL arasında olmalı.');
    return cents;
  }
  function moneySelection(value, start, end) {
    const clamp = n => Math.max(0, Math.min(value.length, Number.isFinite(n) ? Math.trunc(n) : value.length));
    return [clamp(start), clamp(end ?? start)].sort((a, b) => a - b);
  }
  function unchangedMoney(value, start, end) {
    [start, end] = moneySelection(value, start, end);
    return { value, selectionStart: start, selectionEnd: end, accepted: false };
  }
  function moneyPosition(whole, digit) {
    if (digit <= 0) return 0;
    let seen = 0;
    for (let i = 0; i < whole.length; i++) if (/\d/.test(whole[i]) && ++seen === digit) return i + 1;
    return whole.length;
  }
  function moneyResult(whole, fraction, position, endPosition = position) {
    const leading = whole.length - whole.replace(/^0+(?=\d)/, '').length;
    whole = whole.replace(/^0+(?=\d)/, '') || '0';
    fraction = fraction.padEnd(2, '0');
    if (!/^\d+$/.test(whole) || !/^\d{2}$/.test(fraction)) return null;
    try { parseCents(`${whole},${fraction}`, true); } catch (_) { return null; }
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const value = `${grouped},${fraction}`;
    const place = p => p.fraction ? grouped.length + 1 + Math.max(0, Math.min(2, p.index)) : moneyPosition(grouped, Math.max(0, p.index - leading));
    return { value, selectionStart: place(position), selectionEnd: place(endPosition), accepted: true };
  }
  /** Render whole lira and two kuruş digits immediately; the caret stays in its numeric section. */
  function formatMoneyInput(value, start = String(value).length, end = start) {
    value = String(value); [start, end] = moneySelection(value, start, end);
    if (!value.trim()) return { value: '', selectionStart: 0, selectionEnd: 0, accepted: true };
    const parts = moneyParts(value, true);
    if (!parts) return unchangedMoney(value, start, end);
    const trim = value.length - value.trimStart().length;
    const position = cursor => {
      cursor = Math.max(0, cursor - trim);
      if (parts.decimal >= 0 && cursor > parts.decimal) return { fraction: true, index: parts.input.slice(parts.decimal + 1, cursor).replace(/\D/g, '').length };
      return { fraction: false, index: parts.input.slice(0, parts.decimal < 0 ? cursor : Math.min(cursor, parts.decimal)).replace(/\D/g, '').length };
    };
    return moneyResult(parts.whole, parts.fraction, position(start), position(end)) || unchangedMoney(value, start, end);
  }
  /** Apply beforeinput edits to a formatted TL field without treating generated ,00 as typed digits. */
  function editMoneyInput(value, start, end, { inputType = 'insertText', data = null } = {}) {
    value = String(value); [start, end] = moneySelection(value, start, end);
    const previous = unchangedMoney(value, start, end);
    const current = formatMoneyInput(value, start, end);
    if (!current.accepted) return previous;
    value = current.value; start = current.selectionStart; end = current.selectionEnd;
    const comma = value.indexOf(','), whole = comma < 0 ? '' : value.slice(0, comma).replace(/\./g, ''), fraction = comma < 0 ? '' : value.slice(comma + 1);
    const position = cursor => cursor > comma && comma >= 0
      ? { fraction: true, index: cursor - comma - 1 }
      : { fraction: false, index: value.slice(0, cursor).replace(/\D/g, '').length };
    const from = position(start), to = position(end), all = start === 0 && end === value.length;
    const apply = (w, f, p, deleting = false) => {
      if (deleting && !w && !/[1-9]/.test(f)) return { value: '', selectionStart: 0, selectionEnd: 0, accepted: true };
      return moneyResult(w, f, p) || previous;
    };
    if (inputType.startsWith('insert')) {
      if (typeof data !== 'string' || !data.length) return previous;
      if ((data === ',' || data === '.') && start === end) {
        if (!value) return moneyResult('0', '', { fraction: true, index: 0 });
        return { value, selectionStart: comma + 1, selectionEnd: comma + 1, accepted: true };
      }
      if (all || !value) {
        const formatted = formatMoneyInput(data);
        return formatted.accepted ? formatted : previous;
      }
      if (!/^\d+$/.test(data)) {
        const raw = value.slice(0, start) + data + value.slice(end);
        const formatted = formatMoneyInput(raw, start + data.length);
        return formatted.accepted ? formatted : previous;
      }
      if (from.fraction) {
        if (!to.fraction || from.index + data.length > 2) return previous;
        const replaced = end > start ? to.index : from.index + data.length;
        return apply(whole, (fraction.slice(0, from.index) + data + fraction.slice(replaced)).padEnd(2, '0'), { fraction: true, index: from.index + data.length });
      }
      const tail = to.fraction ? whole.length : to.index;
      const nextFraction = to.fraction ? fraction.slice(to.index).padEnd(2, '0') : fraction;
      return apply(whole.slice(0, from.index) + data + whole.slice(tail), nextFraction, { fraction: false, index: from.index + data.length });
    }
    if (!['deleteContentBackward', 'deleteContentForward', 'deleteByCut'].includes(inputType)) return previous;
    if (!value) return previous;
    if (all) return { value: '', selectionStart: 0, selectionEnd: 0, accepted: true };
    if (start !== end) {
      const w = from.fraction ? whole : whole.slice(0, from.index) + whole.slice(to.fraction ? whole.length : to.index);
      const f = to.fraction ? fraction.slice(0, from.fraction ? from.index : 0) + fraction.slice(to.index) : fraction;
      return apply(w, f, from, true);
    }
    if (inputType === 'deleteByCut') return previous;
    if (from.fraction) {
      const index = inputType === 'deleteContentBackward' ? from.index - 1 : from.index;
      if (index < 0) return { value, selectionStart: comma, selectionEnd: comma, accepted: true };
      if (index >= 2) return previous;
      return apply(whole, fraction.slice(0, index) + fraction.slice(index + 1), { fraction: true, index }, true);
    }
    const index = inputType === 'deleteContentBackward' ? from.index - 1 : from.index;
    if (index < 0) return previous;
    if (index >= whole.length) return { value, selectionStart: comma + 1, selectionEnd: comma + 1, accepted: true };
    return apply(whole.slice(0, index) + whole.slice(index + 1), fraction, { fraction: false, index }, true);
  }
  function roundCents(value) {
    const [coefficient, exponent = '0'] = String(value).split('e');
    return Math.round(Number(`${coefficient}e${Number(exponent) + 2}`));
  }
  function centsInput(cents) { return (cents / 100).toFixed(2).replace('.', ','); }
  function safeSum(values) {
    let total = 0;
    for (const value of values) {
      total += value;
      ensure(Number.isSafeInteger(total) && Math.abs(total) <= MAX_TOTAL, 'Toplam tutar güvenli hesaplama sınırını aşıyor.');
    }
    return total;
  }
  function attachment(value) {
    ensure(value && typeof value === 'object' && validId(value.id), 'Belge kimliği geçersiz.');
    const name = text(value.name, 250, 'Belge adı', true);
    ensure(MIME_TYPES.has(value.type), 'Bu belge türü desteklenmiyor. SVG ve HTML dosyaları kabul edilmez.');
    ensure(Number.isSafeInteger(value.size) && value.size >= 0 && value.size <= 8 * 1024 * 1024, 'Belge boyutu geçersiz.');
    ensure(typeof value.url === 'string' && value.url.length <= 12 * 1024 * 1024, 'Belge verisi geçersiz.');
    const prefix = `data:${value.type};base64,`;
    ensure(value.url.startsWith(prefix), 'Belge yalnızca dosya verisi içerebilir.');
    const encoded = value.url.slice(prefix.length);
    ensure(encoded.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(encoded), 'Belge verisi bozuk.');
    const bytes = encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
    ensure(bytes === value.size, 'Belge boyutu ile içeriği uyuşmuyor.');
    return { id: value.id, name, type: value.type, size: value.size, url: value.url };
  }
  const planFrequencies = ['once','weekly','monthly','quarterly','yearly'];
  function normalizePlans(value, ids, fileIds) {
    ensure(Array.isArray(value) && value.length <= 1000, 'Plan listesi geçersiz (en fazla 1000).');
    const seen = new Set();
    return value.map(p => {
      ensure(p && validId(p.id) && !seen.has(p.id) && ids.has(p.kasaId), 'Plan kimliği veya hesabı geçersiz.');
      seen.add(p.id);
      ensure(['income','expense'].includes(p.type) && planFrequencies.includes(p.frequency), 'Plan türü geçersiz.');
      ensure(validDate(p.startDate) && (!p.endDate || validDate(p.endDate) && p.endDate >= p.startDate), 'Plan tarihleri geçersiz.');
      ensure(Number.isSafeInteger(p.amountCents) && p.amountCents > 0 && p.amountCents <= MAX_CENTS, 'Plan tutarı geçersiz.');
      ensure(p.settled === undefined || Array.isArray(p.settled) && p.settled.length <= 10000 && p.settled.every(validDate), 'Gerçekleşen plan tarihleri geçersiz.');
      ensure(p.archived === undefined || typeof p.archived === 'boolean', 'Arşiv durumu geçersiz.');
      ensure(p.attachments === undefined || Array.isArray(p.attachments) && p.attachments.length <= 20, 'Plan belgeleri geçersiz.');
      const extra = {};
      if(p.customerName !== undefined) extra.customerName=text(p.customerName,200,'Cari adı');
      if(p.description !== undefined) extra.description=text(p.description,2000,'Açıklama');
      if(p.archived !== undefined) extra.archived=p.archived;
      if(p.attachments !== undefined) extra.attachments=p.attachments.map(a=>{const f=attachment(a);ensure(!fileIds.has(f.id),'Belge kimliği tekrarlı.');fileIds.add(f.id);return f;});
      return { ...extra, id:p.id, kasaId:p.kasaId, type:p.type, amountCents:p.amountCents, title:text(p.title,200,'Plan adı',true).trim(), category:text(p.category ?? '',100,'Kategori'), startDate:p.startDate, endDate:p.endDate || '', frequency:p.frequency, settled:[...new Set(p.settled || [])].sort() };
    });
  }
  function shiftPlanDate(date, n, frequency) {
    const d = new Date(date+'T12:00:00Z');
    if (frequency === 'weekly') d.setUTCDate(d.getUTCDate()+7*n);
    else {
      const day=d.getUTCDate(), step=frequency==='monthly'?1:frequency==='quarterly'?3:12;
      d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth()+step*n);
      const last=new Date(d); last.setUTCMonth(last.getUTCMonth()+1,0);
      d.setUTCDate(Math.min(day,last.getUTCDate()));
    }
    return d.toISOString().slice(0,10);
  }
  function planOccurrences(plan, from, to) {
    const result=[], settled=new Set(plan.settled || []);
    if(plan.archived)return result;
    for(let n=0;n<20000;n++) {
      if(n && plan.frequency==='once') break;
      const date=n?shiftPlanDate(plan.startDate,n,plan.frequency):plan.startDate;
      if(!validDate(date) || date>to || (plan.endDate && date>plan.endDate)) break;
      if(date>=from && !settled.has(date)) result.push({date,plan});
    }
    return result;
  }
  function horizonDate(from, count, grouping) {
    ensure(validDate(from) && Number.isInteger(count) && count>=1 && ['daily','weekly','monthly','yearly'].includes(grouping),'Geçerli bir süre girin.');
    const limits={daily:3650,weekly:520,monthly:120,yearly:10};
    ensure(count<=limits[grouping],'En fazla 10 yıllık projeksiyon yapılabilir.');
    if(grouping==='daily'||grouping==='weekly'){
      const d=new Date(from+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+count*(grouping==='weekly'?7:1));return d.toISOString().slice(0,10);
    }
    return shiftPlanDate(from,count,grouping);
  }
  function projection(plans, transactions, from, to, grouping='monthly', duration=null) {
    ensure(validDate(from)&&validDate(to)&&from<=to,'Geçerli bir projeksiyon tarihi seçin.');
    ensure((Date.parse(to)-Date.parse(from))/86400000<=3660,'Projeksiyon en fazla 10 yıllık olabilir.');
    ensure(['daily','weekly','monthly','yearly'].includes(grouping),'Gruplama geçersiz.');
    let balance=totals(transactions.filter(t=>t.date<=from)).balance;
    const opening=balance, events=[];
    for(const plan of plans) {
      for(const e of planOccurrences(plan,from,to)) events.push({date:e.date,type:plan.type,amountCents:plan.amountCents,planId:plan.id,title:plan.title});
    }
    for(const t of transactions) if(t.date>from&&t.date<=to) events.push({date:t.date,type:t.type,amountCents:t.amountCents,title:t.description||t.customerName||'Kayıtlı işlem'});
    events.sort((a,b)=>a.date.localeCompare(b.date));
    let cursor=from, i=0, rows=[], minBalance=opening;
    while(cursor<=to) {
      const d=new Date(cursor+'T12:00:00Z');
      let boundary;
      if(duration!==null) boundary=horizonDate(from,rows.length+1,grouping);
      else {
        if(grouping==='weekly') d.setUTCDate(d.getUTCDate()+6);
        else if(grouping==='monthly') d.setUTCMonth(d.getUTCMonth()+1,0);
        else if(grouping==='yearly') d.setUTCMonth(11,31);
        boundary=d.toISOString().slice(0,10);
      }
      const end=boundary<to?boundary:to;
      let income=0,expense=0;
      while(i<events.length&&events[i].date<=end) {
        const date=events[i].date; let net=0;
        while(i<events.length&&events[i].date===date) {
          const e=events[i++]; if(e.type==='income') income=safeSum([income,e.amountCents]); else expense=safeSum([expense,e.amountCents]);
          net=safeSum([net,e.type==='income'?e.amountCents:-e.amountCents]);
        }
        balance=safeSum([balance,net]); minBalance=Math.min(minBalance,balance);
      }
      rows.push({start:cursor,end,income,expense,balance});
      if(end===to) break;
      const next=new Date(end+'T12:00:00Z'); next.setUTCDate(next.getUTCDate()+1); cursor=next.toISOString().slice(0,10);
    }
    return {opening,balance,minBalance,rows,events,income:safeSum(rows.map(r=>r.income)),expense:safeSum(rows.map(r=>r.expense))};
  }
  function normalizeState(value) {
    ensure(value && typeof value === 'object' && [undefined, 1, 2].includes(value.version), 'Yedek sürümü desteklenmiyor.');
    ensure(Array.isArray(value.kasalar) && value.kasalar.length <= 500, 'Hesap listesi geçersiz (en fazla 500 hesap).');
    ensure(Array.isArray(value.transactions) && value.transactions.length <= 20000, 'İşlem listesi geçersiz (en fazla 20.000 işlem).');
    const legacy = value.version !== 2;
    const ids = new Set(), names = new Set();
    const timestamp = (v, fallback) => {
      if (v === undefined && legacy) return fallback;
      ensure(typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)), 'Kayıt zamanı geçersiz.');
      return new Date(v).toISOString();
    };
    const kasalar = value.kasalar.map(k => {
      ensure(k && validId(k.id) && !ids.has(k.id), 'Hesap kimliği geçersiz veya tekrarlı.');
      ids.add(k.id);
      const name = text(k.name, 120, 'Hesap adı', true).trim();
      const key = normalizeName(name);
      ensure(!names.has(key), 'Hesap adları tekrarlanamaz.');
      names.add(key);
      ensure(k.parentId == null || validId(k.parentId), 'Üst hesap kimliği geçersiz.');
      ensure(k.includeInParentTotals === undefined || typeof k.includeInParentTotals === 'boolean', 'Alt hesap toplama seçimi geçersiz.');
      return { id: k.id, name, parentId: k.parentId ?? null, includeInParentTotals: k.includeInParentTotals !== false, createdAt: timestamp(k.createdAt, '1970-01-01T00:00:00.000Z') };
    });
    const byId = new Map(kasalar.map(k => [k.id, k]));
    for (const k of kasalar) {
      const seen = new Set([k.id]);
      let parent = k.parentId;
      while (parent) {
        ensure(byId.has(parent), 'Üst hesabı bulunamayan hesap var.');
        ensure(!seen.has(parent), 'Hesap ağında döngü var.');
        seen.add(parent);
        ensure(seen.size <= 32, 'En fazla 32 hesap seviyesi desteklenir.');
        parent = byId.get(parent).parentId;
      }
    }
    const txIds = new Set(), fileIds = new Set();
    const transactions = value.transactions.map(t => {
      ensure(t && validId(t.id) && !txIds.has(t.id), 'İşlem kimliği geçersiz veya tekrarlı.');
      txIds.add(t.id);
      ensure(ids.has(t.kasaId), 'İşlemin bağlı olduğu hesap bulunamıyor.');
      ensure(['income', 'expense'].includes(t.type), 'İşlem türü geçersiz.');
      ensure(validDate(t.date), 'İşlem tarihi geçersiz.');
      let amountCents = t.amountCents;
      if (legacy) {
        ensure(typeof t.amount === 'number' && Number.isFinite(t.amount) && t.amount > 0, 'Eski kaydın tutarı geçersiz.');
        amountCents = roundCents(t.amount);
      }
      ensure(Number.isSafeInteger(amountCents) && amountCents > 0 && amountCents <= MAX_CENTS, 'İşlem tutarı geçersiz.');
      ensure(t.attachments === undefined || (Array.isArray(t.attachments) && t.attachments.length <= 20), 'En fazla 20 belge eklenebilir.');
      const attachments = (t.attachments || []).map(a => {
        const file = attachment(a);
        ensure(!fileIds.has(file.id), 'Belge kimliği tekrarlı.');
        fileIds.add(file.id);
        return file;
      });
      ensure(t.archived === undefined || typeof t.archived === 'boolean','Arşiv durumu geçersiz.');
      return { ...(t.archived===undefined?{}:{archived:t.archived}), id: t.id, kasaId: t.kasaId, type: t.type, amountCents, date: t.date,
        customerName: text(t.customerName ?? '', 200, 'Cari adı'), description: text(t.description ?? '', 2000, 'Açıklama'),
        attachments, createdAt: timestamp(t.createdAt, `${t.date}T12:00:00.000Z`) };
    });
    safeSum(transactions.map(t => t.amountCents));
    return { version: 2, kasalar, transactions, ...(value.plans === undefined ? {} : { plans: normalizePlans(value.plans, ids, fileIds) }), activeKasaId: ids.has(value.activeKasaId) ? value.activeKasaId : (kasalar[0]?.id || null),
      revision: typeof value.revision === 'string' && value.revision.length <= 120 ? value.revision : null };
  }
  function descendants(accounts, id, includedOnly = false) {
    const children = new Map();
    for (const account of accounts) {
      if (includedOnly && !account.includeInParentTotals) continue;
      if (!children.has(account.parentId)) children.set(account.parentId, []);
      children.get(account.parentId).push(account.id);
    }
    const result = new Set([id]), queue = [id];
    for (let i = 0; i < queue.length; i++) for (const child of children.get(queue[i]) || []) {
      if (!result.has(child)) { result.add(child); queue.push(child); }
    }
    return result;
  }
  function totals(transactions) {
    const income = safeSum(transactions.filter(t => t.type === 'income').map(t => t.amountCents));
    const expense = safeSum(transactions.filter(t => t.type === 'expense').map(t => t.amountCents));
    return { income, expense, balance: income - expense };
  }
  function filterTransactions(transactions, filters) {
    const q = normalizeName(filters.searchText);
    const min = filters.minAmount ? parseCents(filters.minAmount, true) : 0;
    const max = filters.maxAmount ? parseCents(filters.maxAmount, true) : MAX_CENTS;
    ensure(!filters.startDate || validDate(filters.startDate), 'Başlangıç tarihi geçersiz.');
    ensure(!filters.endDate || validDate(filters.endDate), 'Bitiş tarihi geçersiz.');
    ensure(!filters.startDate || !filters.endDate || filters.startDate <= filters.endDate, 'Başlangıç tarihi bitiş tarihinden sonra olamaz.');
    ensure(min <= max, 'Minimum tutar maksimum tutardan büyük olamaz.');
    return transactions.filter(t => (!q || normalizeName(`${t.customerName} ${t.description}`).includes(q))
      && (filters.type === 'all' || t.type === filters.type) && (!filters.startDate || t.date >= filters.startDate)
      && (!filters.endDate || t.date <= filters.endDate) && t.amountCents >= min && t.amountCents <= max)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  }
  function saveSnapshot(storage, key, candidate, expectedRaw) {
    // Compare the complete stored snapshot, including legacy snapshots without a revision.
    ensure(storage.getItem(key) === expectedRaw, 'Veriler başka bir sekmede değişti. Güncel verileri yükleyin; form taslağınız korunacak.');
    const normalized = normalizeState(candidate);
    const serialized = JSON.stringify(normalized);
    storage.setItem(key, serialized); // Exceptions must reach the UI. Never acknowledge failed writes.
    return { state: normalized, raw: serialized };
  }
  return { MAX_CENTS, MAX_FILE_BYTES, MIME_TYPES, normalizeName, localDate, validDate, parseCents, formatMoneyInput, editMoneyInput, roundCents, centsInput,
    safeSum, attachment, normalizeState, descendants, totals, filterTransactions, saveSnapshot, planOccurrences, projection, horizonDate };
});
