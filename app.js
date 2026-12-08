'use strict';

const Core = window.KasaCore;
const copyData = value => typeof window.structuredClone === 'function' ? window.structuredClone(value) : JSON.parse(JSON.stringify(value));
const STORAGE_KEY = 'kasa-pro-data-v1'; // Keep existing installations and data.
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
const today = () => Core.localDate();
const currencyFormat = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });
const money = cents => {
  const absolute = BigInt(Math.abs(cents));
  const parts = currencyFormat.formatToParts(absolute / 100n);
  return (cents < 0 ? '−' : '') + parts.map(part => part.type === 'fraction' ? String(absolute % 100n).padStart(2, '0') : part.value).join('');
};
const dateText = value => new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${value}T12:00:00`));
const emptyState = () => ({ version: 2, kasalar: [], transactions: [], activeKasaId: null, revision: null });
const emptyFilters = () => ({ searchText: '', startDate: '', endDate: '', minAmount: '', maxAmount: '', type: 'all' });
let state = emptyState();
let storedRaw = null;
let recoveryRaw = null;
let loadError = '';
let booting = true;
const device = window.KasaNative.createRuntime({ core: Core, key: STORAGE_KEY });
let billingContext = null;
let purchaseBusy = false;
let currentTab = 'network';
let filters = emptyFilters();
let groupBy = 'daily';
let filterExpanded = false;
let saving = false;
let filePending = false;
let externalChange = false;
let pendingImport = null;
let modalTrigger = null;
let modalCleanup = null;
let draft = blankDraft();
let calc = { display: '0', previous: null, operation: null, overwrite: false };
const commonIncome = ['Satış', 'Hizmet bedeli', 'Tahsilat', 'Maaş', 'İade', 'Diğer gelir'];
const commonExpense = ['Kira', 'Fatura', 'Malzeme', 'Ulaşım', 'Yemek', 'Maaş ödemesi', 'Diğer gider'];
let suggestionState = null;
const suggestionIndexes = new Map();

function blankDraft(accountId = null) {
  return { id: null, original: null, kasaId: accountId, type: 'income', amount: '', customerName: '', description: '', date: today(), frequency: 'once', plannedMode: false, planEnd: '', category: '', attachments: [], dirty: false };
}
function activeAccount() { return state.kasalar.find(k => k.id === state.activeKasaId); }
function descendants(id, included = false) { return Core.descendants(state.kasalar, id, included); }
function accountTransactions(id) {
  const ids = descendants(id, true);
  return state.transactions.filter(t => ids.has(t.kasaId));
}
function balance(id) { return Core.totals(accountTransactions(id)).balance; }
function accountDepth(account) {
  let count = 0, parent = account.parentId;
  while (parent) { count++; parent = state.kasalar.find(k => k.id === parent)?.parentId; }
  return count;
}
function sortedAccounts() {
  const result = [];
  function append(parent) {
    state.kasalar.filter(k => k.parentId === parent).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name, 'tr')).forEach(k => { result.push(k); append(k.id); });
  }
  append(null);
  return result;
}
function accountOptions(selected, excluded = new Set()) {
  return sortedAccounts().filter(k => !excluded.has(k.id)).map(k => `<option value="${esc(k.id)}" ${k.id === selected ? 'selected' : ''}>${'— '.repeat(accountDepth(k))}${esc(k.name)}</option>`).join('');
}
async function loadInitialState() {
  try {
    const loaded = await device.load();
    storedRaw = loaded.raw; state = loaded.state; recoveryRaw = loaded.recoveryRaw;
  } catch (error) {
    storedRaw = error.raw ?? null; recoveryRaw = storedRaw;
    loadError = `Mevcut veriler açılamadı: ${error.message} Ayarlardan ham kaydı dışa aktarabilir ve geçerli bir yedek yükleyebilirsiniz. Mevcut kayıt değiştirilmedi.`;
  }
  draft = blankDraft(state.activeKasaId);
}
function notice(message, persistent = false) {
  const el = $('#notice');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(notice.timer);
  if (!persistent) notice.timer = setTimeout(() => el.classList.add('hidden'), 6500);
}
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 3200);
}
function showError(error, inline = null) {
  const message = error.name === 'QuotaExceededError'
    ? 'Tarayıcı depolaması dolu. Değişiklik kaydedilmedi; formunuz korundu. Yedek alın veya ekli belgeleri azaltın.'
    : error.name === 'SecurityError' ? 'Tarayıcı yerel kaydı engelliyor. Değişiklik kaydedilmedi; formunuz korundu.' : error.message;
  if (inline && $(inline)) { $(inline).textContent = message; $(inline).focus(); }
  else notice(message, true);
}
async function commit(mutator, options = {}) {
  if (saving || booting) return false;
  saving = true;
  updateSaveButtons();
  try {
    const write = async () => {
      if (loadError && !options.recovery) throw new Error('Mevcut veriler okunamadığı için kayıt korumaya alındı. Ayarlardan ham kaydı dışa aktarıp geçerli bir yedek yükleyin.');
      const candidate = copyData(state);
      mutator(candidate); candidate.version = 2; candidate.revision = uid();
      const validated = Core.normalizeState(candidate);
      await device.checkAccess(state, validated, { importing: Boolean(options.importing) });
      let createdRecovery = false;
      if (!device.isNative && recoveryRaw && !loadError) {
        try { if (!localStorage.getItem('kasa-pro-recovery-v1')) { localStorage.setItem('kasa-pro-recovery-v1', recoveryRaw); createdRecovery = true; } } catch (_) { /* Original remains available this session. */ }
      }
      let result;
      try { result = await device.save(validated, storedRaw); }
      catch (error) {
        if (createdRecovery && error.name === 'QuotaExceededError') {
          localStorage.removeItem('kasa-pro-recovery-v1'); result = await device.save(validated, storedRaw);
        } else throw error;
      }
      state = result.state; storedRaw = result.raw; externalChange = false;
      if (options.recovery) loadError = '';
    };
    if (navigator.locks?.request) await navigator.locks.request('kasa-pro-write', write);
    else await write();
    if (options.render !== false) render();
    return true;
  } catch (error) {
    if (error.code === 'MULTI_ACCOUNT_REQUIRED') { showMultiAccountPaywall(); return false; }
    if (!device.isNative) { try { externalChange = localStorage.getItem(STORAGE_KEY) !== storedRaw; } catch (_) { /* Storage unavailable. */ } }
    if (error.code === 'STORAGE_CONFLICT') externalChange = true;
    showError(error, options.errorTarget); updateSyncBanner();
    return false;
  } finally { saving = false; updateSaveButtons(); }
}
function updateSaveButtons() {
  document.querySelectorAll('[data-save]').forEach(button => { button.disabled = saving || filePending || (button.dataset.action === 'confirm-import' && !importCheckpoint); });
  document.querySelectorAll('#transaction-form input, #transaction-form select, #transaction-form button:not([data-save]), #account-form input, #account-form select, #move-form select').forEach(el => { el.disabled = saving; });
  const hint = $('#draft-status');
  if (hint) hint.textContent = filePending ? 'Belgeler okunuyor…' : saving ? 'Kaydediliyor…' : draft.dirty ? 'Kaydedilmemiş taslak · Sekmeler arasında korunur' : 'Bu cihazda saklanır · Düzenli yedek alın';
}
function updateSyncBanner() { $('#sync-banner').classList.toggle('hidden', !externalChange); }
function render() {
  const account = activeAccount();
  if (!account) currentTab = 'network';
  $('#active-kasa-label').textContent = account ? `${account.name} · ${descendants(account.id, true).size - 1} alt hesap dahil` : 'İlk hesabınızı oluşturarak başlayın';
  $('#account-button-label').textContent = account?.name || 'Hesap Seç';
  document.querySelectorAll('.nav-item').forEach(button => {
    button.classList.toggle('active', button.dataset.tab === currentTab);
    if (button.dataset.tab === currentTab) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    button.disabled = !account && button.dataset.tab !== 'network';
  });
  let txs = account ? accountTransactions(account.id) : [];
  let filterError = '';
  if (account && currentTab === 'list') {
    try { txs = Core.filterTransactions(txs, filters); } catch (error) { txs = []; filterError = error.message; }
  }
  $('#app').classList.toggle('projection-view', currentTab === 'projection');
  $('#tab-content').classList.remove('forecast-stale');
  $('#summary').innerHTML = account ? summaryHTML(txs) : '';
  $('#summary-caption').textContent = !account ? '' : currentTab === 'list' ? 'Filtrelenen toplam · Arşivlenen gerçek işlemler dahil' : 'Hesabın tüm dönem toplamı · Dahil edilen alt hesaplarla birlikte';
  $('#tab-content').innerHTML = currentTab === 'list' ? listHTML(txs, filterError) : currentTab === 'add' ? formHTML() : currentTab === 'projection' ? projectionHTML() : networkHTML();
  const menu = $('#account-menu');
  if (!menu.classList.contains('hidden')) menu.innerHTML = accountMenuHTML();
  updateSaveButtons();
  updateSyncBanner();
  document.dispatchEvent(new Event('kasa:render'));
}
function summaryHTML(txs) {
  const total = Core.totals(txs);
  return [['income', '↗ Gelir', total.income], ['expense', '↘ Gider', total.expense], [total.balance < 0 ? 'negative' : 'balance', '▣ Bakiye', total.balance]].map(([kind, label, amount]) => `<div class="summary-card ${kind}"><div class="summary-label">${label}</div><div class="summary-value" title="${esc(money(amount))}">${money(amount)}</div></div>`).join('');
}
function filterHTML() {
  const active = Object.entries(filters).some(([key, value]) => key === 'type' ? value !== 'all' : value);
  return `<div class="panel filter-panel no-print">
    <div class="search-line"><div class="input-wrap"><span class="input-icon" aria-hidden="true">⌕</span><input id="search-input" data-autocomplete="search" autocomplete="off" name="transaction-search" aria-label="İşlemlerde ara" value="${esc(filters.searchText)}" placeholder="Cari veya açıklama ara…" type="search"></div><button class="icon-button ${filterExpanded || active ? 'active' : ''}" data-action="toggle-filters" aria-label="Filtreler" aria-expanded="${filterExpanded}">☷</button></div>
    ${filterExpanded ? `<div class="filters"><div class="quick-dates">${[['all', 'Tüm dönem'], ['today', 'Bugün'], ['month', 'Bu ay']].map(([key, label]) => `<button data-action="quick-date" data-range="${key}">${label}</button>`).join('')}</div>
    <div class="filter-block"><span class="field-label">İşlem türü</span><div class="segmented">${[['all', 'Tümü'], ['income', 'Gelir'], ['expense', 'Gider']].map(([key, label]) => `<button data-filter-type="${key}" class="${filters.type === key ? 'selected' : ''}" aria-pressed="${filters.type === key}">${label}</button>`).join('')}</div></div>
    <div class="filter-grid">${[['start-date', 'Başlangıç', 'date', filters.startDate], ['end-date', 'Bitiş', 'date', filters.endDate], ['min-amount', 'Min. tutar (₺)', 'text', filters.minAmount], ['max-amount', 'Maks. tutar (₺)', 'text', filters.maxAmount]].map(([id, label, type, value]) => `<div class="field"><label for="${id}">${label}</label><input id="${id}" autocomplete="off" type="${type}" ${type === 'text' ? 'data-money-input inputmode="decimal" placeholder="0,00"' : ''} value="${esc(value)}"></div>`).join('')}</div>
    <div class="filter-block"><span class="field-label">Gruplama</span><div class="segmented four">${[['none', 'Yok'], ['daily', 'Günlük'], ['monthly', 'Aylık'], ['yearly', 'Yıllık']].map(([key, label]) => `<button data-group-by="${key}" class="${groupBy === key ? 'selected' : ''}" aria-pressed="${groupBy === key}">${label}</button>`).join('')}</div></div>${active ? '<button class="clear-filters" data-action="clear-filters">Filtreleri temizle</button>' : ''}</div>` : ''}</div>`;
}
function groupLabel(key) {
  if (groupBy === 'daily') return dateText(key);
  if (groupBy === 'yearly') return key;
  return new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric' }).format(new Date(`${key}-01T12:00:00`));
}
function listHTML(txs, error) {
  const head = filterHTML()+ '<div class="archive-shortcut no-print"><button class="link-button" data-action="open-archive">Arşiv</button></div>'; 
  txs=txs.filter(t=>!t.archived);
  if (error) return `${head}<p class="inline-error" role="alert">${esc(error)}</p>`;
  if (!txs.length) return `${head}<div class="panel empty-state"><div class="empty-inner"><div class="empty-icon">☷</div><h2>Henüz listelenecek işlem yok</h2><p>Bu hesapta işlem oluşturabilir veya filtreleri değiştirebilirsiniz.</p><button class="primary-button" data-tab="add">＋ İşlem ekle</button></div></div>`;
  const groups = new Map();
  txs.forEach(t => { const key = groupBy === 'none' ? 'all' : t.date.slice(0, groupBy === 'daily' ? 10 : groupBy === 'monthly' ? 7 : 4); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(t); });
  return `${head}<p class="result-count" aria-live="polite">${txs.length} işlem listeleniyor</p>${[...groups].map(([key, entries]) => {
    const total = Core.totals(entries);
    return `<div class="group">${groupBy !== 'none' ? `<div class="group-head"><span>${groupLabel(key)}</span><span class="group-totals"><span class="income-text">+${money(total.income)}</span><span class="expense-text">−${money(total.expense)}</span></span></div>` : ''}<div class="panel">${entries.map(transactionHTML).join('')}</div></div>`;
  }).join('')}`;
}
function transactionHTML(t) {
  const account = state.kasalar.find(k => k.id === t.kasaId);
  const meta = [account?.name, t.customerName && t.description ? t.description : '', dateText(t.date)].filter(Boolean).join(' · ');
  return `<button class="tx-row" data-tx-id="${esc(t.id)}"><span class="tx-icon ${t.type}" aria-hidden="true">${t.type === 'income' ? '↗' : '↘'}</span><span class="tx-body"><span class="tx-main"><strong class="tx-title">${esc(t.customerName || t.description || (t.type === 'income' ? 'Gelir' : 'Gider'))}</strong><strong class="tx-amount ${t.type}-text">${t.type === 'income' ? '+' : '−'}${money(t.amountCents)}</strong></span><span class="tx-sub"><span class="tx-meta">${esc(meta)}${t.attachments.length ? `<span class="attachment-badge">${t.attachments.length} belge</span>` : ''}</span></span></span></button>`;
}
function formHTML() {
  if (!draft.id) draft.kasaId = state.activeKasaId;
  const account = state.kasalar.find(item => item.id === draft.kasaId);
  const planned = !draft.id && (draft.plannedMode || draft.frequency !== 'once' || draft.date > today());
  const formatted = Core.formatMoneyInput(draft.amount);
  if (formatted.accepted) draft.amount = formatted.value;
  return `<form id="transaction-form" class="panel form-panel" novalidate>
    <div class="form-heading"><div><p class="eyebrow">KASA HAREKETİ</p><h2>${draft.id ? 'İşlemi düzenle' : 'Yeni işlem'}</h2><p id="form-account-label" class="field-hint">Kayıt hesabı: ${esc(account?.name || 'Hesap bulunamadı')}</p></div>${draft.dirty || draft.id ? '<button type="button" class="link-button" data-action="reset-draft">Yeni işlem</button>' : ''}</div>
    <div class="form-body"><div class="type-toggle">${[['income', '＋ Gelir'], ['expense', '− Gider']].map(([type, label]) => `<button type="button" data-form-type="${type}" class="${draft.type === type ? `selected ${type}` : ''}" aria-pressed="${draft.type === type}">${label}</button>`).join('')}</div>
    ${!draft.id ? `<div class="entry-frequency"><span class="entry-frequency-label">İşlem sıklığı</span><div class="entry-frequency-toggle" role="group" aria-label="İşlem sıklığı"><button type="button" data-action="entry-once" aria-pressed="${!draft.plannedMode && draft.frequency==='once'}" class="${!draft.plannedMode && draft.frequency==='once'?'selected':''}">Tek seferlik</button><button type="button" data-action="entry-recurring" aria-pressed="${draft.plannedMode || draft.frequency!=='once'}" class="${draft.plannedMode || draft.frequency!=='once'?'selected':''}">Düzenli / Vadeli</button></div></div>` : ''}<div class="field amount-field"><label for="form-amount">Tutar (₺) <span aria-hidden="true">*</span></label><div class="amount-entry"><span aria-hidden="true">₺</span><input id="form-amount" data-money-input name="amount" type="text" inputmode="decimal" autocomplete="off" required placeholder="0,00" value="${esc(draft.amount)}" aria-describedby="amount-help form-error"><button type="button" class="calc-trigger" data-action="open-calculator" aria-label="Hesap makinesini aç">⌗</button></div><p id="amount-help" class="field-hint">Tutar yazdıkça biçimlenir (1.234,00). Kuruş için virgül kullanın.</p></div>
    <div class="field"><label for="form-date">${planned ? draft.frequency==='once'?'Vade tarihi *':'İlk vade *' : 'Tarih *'}</label><input id="form-date" name="transaction-date" autocomplete="off" type="date" min="1900-01-01" max="9999-12-31" required value="${esc(draft.date)}"><div class="date-shortcuts"><button type="button" data-action="form-date" data-offset="0">Bugün</button><button type="button" data-action="form-date" data-offset="-1">Dün</button></div></div>
    ${planned ? `<div class="entry-plan-fields"><div class="field ${draft.frequency==='once'?'entry-category':''}"><label for="entry-frequency">Tekrar sıklığı</label><select id="entry-frequency">${Object.entries(frequencyLabels).map(([k,v])=>`<option value="${k}" ${draft.frequency===k?'selected':''}>${k==='once'?'Tek seferlik – vadeli':v}</option>`).join('')}</select></div>${draft.frequency!=='once'?`<div class="field"><label for="entry-plan-end">Son vade <span class="optional">isteğe bağlı</span></label><input id="entry-plan-end" type="date" min="${esc(draft.date)}" value="${esc(draft.planEnd||'')}"></div>`:''}<div class="field entry-category"><label for="entry-category">Kategori</label><select id="entry-category"><option value="">Seçiniz (isteğe bağlı)</option>${planCategories[draft.type].map(c=>`<option ${draft.category===c?'selected':''}>${esc(c)}</option>`).join('')}</select></div><p class="entry-plan-hint">◷ Bu kayıt projeksiyona eklenir. Gerçekleşene kadar kasa bakiyesi değişmez.</p></div>` : ''}<div class="field"><label for="form-customer">Cari / müşteri <span class="optional">isteğe bağlı</span></label><div class="customer-autocomplete"><input id="form-customer" name="customerName" data-autocomplete="customerName" list="customer-suggestions" maxlength="200" autocomplete="off" value="${esc(draft.customerName)}" placeholder="Müşteri veya cari adı"><button type="button" class="customer-history-trigger" data-autocomplete-customer="form-customer" aria-label="Önceki cari ve müşteriler" title="Önceki cari ve müşteriler">⌕</button></div><datalist id="customer-suggestions">${suggestions('customerName').map(s => `<option value="${esc(s)}"></option>`).join('')}</datalist></div>
    <div class="field"><label for="form-description">Açıklama <span class="optional">isteğe bağlı</span></label><input id="form-description" name="description" data-autocomplete="description" list="description-suggestions" maxlength="2000" autocomplete="off" value="${esc(draft.description)}" placeholder="İşlem ne içindi?"><datalist id="description-suggestions">${suggestions('description').map(s => `<option value="${esc(s)}"></option>`).join('')}</datalist><div id="description-chips" class="suggestion-chips">${descriptionChips()}</div></div>
    <details class="attachment-section" ${draft.attachments.length ? 'open' : ''}><summary>⌕ Belge veya fotoğraf ekle <span>${draft.attachments.length ? `(${draft.attachments.length})` : 'isteğe bağlı'}</span></summary><div class="attachment-body"><label class="upload-label" for="file-input">＋ Dosya seç</label><input id="file-input" type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.pdf,.doc,.docx,.xls,.xlsx,.txt"><p class="field-hint">Yeni dosya başına en fazla 1 MB. Büyük fotoğrafları eklemeden önce küçültün.</p><div id="form-attachments" class="attachment-list">${attachmentsHTML(draft.attachments, true)}</div><p id="file-error" class="inline-error" role="alert" tabindex="-1"></p></div></details>
    <p id="form-error" class="inline-error" role="alert" tabindex="-1"></p></div>
    <div class="form-footer"><p id="draft-status" class="field-hint"></p><div class="form-save-actions"><button type="submit" class="primary-button ${draft.type === 'expense' ? 'expense' : ''}" data-save>${draft.id ? 'Değişiklikleri kaydet' : planned ? 'Planı kaydet' : draft.type === 'income' ? 'Geliri kaydet' : 'Gideri kaydet'}</button></div></div></form>`;
}
function entrySuggestions(field, query = '', limit = 8) {
  if (suggestionState !== state) { suggestionIndexes.clear(); suggestionState = state; }
  const scope = field === 'search' ? state.activeKasaId : draft.kasaId;
  const context = JSON.stringify([scope, field === 'description' ? draft.type : '', field === 'description' ? window.KasaSuggestions.fold(draft.customerName) : '']);
  let cached = suggestionIndexes.get(field);
  if (!cached || cached.context !== context) {
    const ids = descendants(scope, field === 'search');
    const index = window.KasaSuggestions.createIndex({ transactions: state.transactions, accountIds: [...ids], field,
      type: draft.type, customerName: draft.customerName, common: draft.type === 'expense' ? commonExpense : commonIncome });
    cached = { context, index }; suggestionIndexes.set(field, cached);
  }
  return cached.index.query(query, limit);
}
function suggestions(field) { return entrySuggestions(field, '', 40).map(option => option.value); }
function descriptionChips() { return entrySuggestions('description', '', 5).map(s => `<button type="button" data-description="${esc(s.value)}">${esc(s.value)}</button>`).join(''); }
function refreshEntrySuggestions() {
  if ($('#customer-suggestions')) $('#customer-suggestions').innerHTML = suggestions('customerName').map(s => `<option value="${esc(s)}"></option>`).join('');
  if ($('#description-suggestions')) $('#description-suggestions').innerHTML = suggestions('description').map(s => `<option value="${esc(s)}"></option>`).join('');
  if ($('#description-chips')) $('#description-chips').innerHTML = descriptionChips();
  document.dispatchEvent(new Event('kasa:suggestions'));
}
function attachmentsHTML(files, removable) {
  return files.map(a => `<div class="attachment">${['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(a.type) ? `<img src="${esc(a.url)}" alt="" loading="lazy">` : '<span class="attachment-icon" aria-hidden="true">▤</span>'}<span class="attachment-info"><strong>${esc(a.name)}</strong><small>${(a.size / 1024).toFixed(1)} KB</small></span>${removable ? `<button type="button" class="close-button" data-remove-attachment="${esc(a.id)}" aria-label="${esc(a.name)} belgesini kaldır">×</button>` : `<button type="button" class="link-button" data-download-attachment="${esc(a.id)}">İndir</button>`}</div>`).join('');
}
function networkHTML() {
  const roots = state.kasalar.filter(k => !k.parentId);
  return `<div class="panel network-panel" data-drop-root><div class="network-title"><div><h2 class="section-title">⌘ Alt/üst hesap şeması <small>${state.kasalar.length} hesap</small></h2><p>Kartın üst kısmından tutup sürükleyin; yeşil hedefe bırakın.<br>Telefonda ⠿ düğmesine dokunup hedef hesabı seçebilirsiniz.</p></div><button class="primary-button" style="width:auto" data-action="add-account">＋ Ana hesap</button></div><p id="account-drag-help" class="sr-only">Hesabı sürükleyin veya taşı düğmesine basıp bir hedef seçin. Klavyede ok tuşlarıyla hedef seçin, Enter ile bırakın, Escape ile iptal edin.</p><div class="tree">${roots.map(treeNodeHTML).join('') || '<div class="network-empty"><span class="empty-icon">⌂</span><h2>Kasalarınızı tek yerde takip edin</h2><p>Bir ana hesap oluşturun, gerekiyorsa alt hesaplar ekleyin.</p><button class="primary-button" data-action="add-account">İlk hesabımı oluştur</button></div>'}</div>${roots.length ? '<div class="root-drop-hint" data-root-drop-area>Ana hesap yapmak için buraya bırakın</div>' : ''}</div>`;
}
function treeNodeHTML(k) {
  const children = state.kasalar.filter(child => child.parentId === k.id);
  return `<div class="tree-root"><div class="tree-node ${k.id === state.activeKasaId ? 'active' : ''}" data-drag-id="${esc(k.id)}"><div class="node-top"><button class="node-select" data-select-account="${esc(k.id)}"><strong>${esc(k.name)}</strong><small>${money(balance(k.id))} · ${descendants(k.id, true).size - 1} alt hesap</small></button><button type="button" class="drag-handle" data-drag-handle aria-expanded="false" aria-label="${esc(k.name)} hesabını taşı" aria-describedby="account-drag-help" title="Sürükleyin veya dokunup hedef seçin">⠿</button></div>${k.parentId && !k.includeInParentTotals ? '<span class="excluded-badge">Üst hesap toplamına dahil değil</span>' : ''}<div class="node-actions"><button data-action="add-account" data-parent-id="${esc(k.id)}">＋ Alt</button><button data-action="edit-account" data-account-id="${esc(k.id)}">Düzenle</button><button data-action="delete-account" data-account-id="${esc(k.id)}">Sil</button></div></div>${children.length ? `<div class="tree-children">${children.map(treeNodeHTML).join('')}</div>` : ''}</div>`;
}
function accountMenuHTML() {
  return `<div class="menu-heading">Hesaplar</div>${sortedAccounts().map(k => `<div class="account-row ${k.id === state.activeKasaId ? 'selected' : ''}"><button class="account-select" data-select-account="${esc(k.id)}" style="padding-left:${Math.min(accountDepth(k), 5) * 12}px"><strong>${k.parentId ? '↳ ' : ''}${esc(k.name)}</strong><small>${money(balance(k.id))}</small></button><button class="row-icon" data-action="edit-account" data-account-id="${esc(k.id)}" aria-label="${esc(k.name)} hesabını düzenle">✎</button><button class="row-icon" data-action="move-account-transactions" data-account-id="${esc(k.id)}" aria-label="${esc(k.name)} hesabının işlemlerini taşı">⇄</button></div>`).join('') || '<p class="panel-pad">Henüz hesap yok.</p>'}`;
}

function showMultiAccountPaywall() {
  if (!device.isNative || billingContext) return;
  const fragment = document.createDocumentFragment();
  const context = { fragment, focus: document.activeElement, trigger: modalTrigger, pendingImport, importCheckpoint };
  while ($('#modal-root').firstChild) fragment.appendChild($('#modal-root').firstChild);
  billingContext = context;
  openModal('Çoklu Hesap', `<div class="plan-card"><p class="eyebrow">TEK SEFERLİK SATIN ALMA</p><h3>Ana hesaplarınızı ayrı ayrı takip edin</h3><p>Bir ana hesap ve onun alt hesapları ücretsizdir. İkinci ve sonraki ana hesaplar için Çoklu Hesap özelliğini bir kez satın alın.</p><ul><li>Birden fazla ana hesap</li><li>Ana hesaplar arasında işlem taşıma</li><li>Mevcut hesap ağacı, işlemler ve yedekleme</li></ul><p class="field-hint">Abonelik yoktur. Aynı Apple hesabındaki satın alımınızı geri yükleyebilirsiniz. Mevcut kayıtlarınızı görüntülemek ve yedeklemek için satın alma gerekmez.</p></div><p id="purchase-status" role="status" class="field-hint">Satın alma bilgileri yükleniyor…</p><p id="purchase-error" class="inline-error" role="alert" tabindex="-1"></p><button class="primary-button" data-action="purchase-multi-account" disabled>Satın alma bilgileri yükleniyor…</button><div class="purchase-actions"><button class="secondary-button" data-action="restore-purchases">Satın alımları geri yükle</button><button class="link-button" data-action="retry-purchase-status">Tekrar dene</button></div><p class="field-hint">Satın aldıktan sonra önceki ekrana dönüp işleminizi tamamlayın. Girdiğiniz bilgiler korunur.</p>`, '<button class="secondary-button" data-action="close-modal">Önceki ekrana dön</button>');
  refreshPurchaseStatus();
}
function returnFromPaywall() {
  const context = billingContext;
  if (!context) return;
  billingContext = null;
  $('#modal-root').replaceChildren(context.fragment);
  pendingImport = context.pendingImport; importCheckpoint = context.importCheckpoint; modalTrigger = context.trigger;
  document.body.classList.toggle('modal-open', Boolean($('#modal-root').firstChild));
  updateSaveButtons();
  document.dispatchEvent(new Event('kasa:render'));
  if (context.focus?.isConnected) context.focus.focus({ preventScroll: true });
  else ($('.modal') || $(`[data-tab="${currentTab}"]`))?.focus();
}
async function refreshPurchaseStatus() {
  const context = billingContext;
  if (!context || purchaseBusy) return;
  try {
    const status = await device.getPurchaseStatus();
    if (context !== billingContext) return;
    const button = $('[data-action="purchase-multi-account"]');
    button.disabled = status.isPro === true || !status.productAvailable || !status.price;
    button.textContent = status.isPro ? 'Çoklu Hesap açık' : status.price ? `${status.price} · Bir kez satın al` : 'Satın alma şu anda kullanılamıyor';
    $('#purchase-status').textContent = status.isPro ? 'Satın alımınız doğrulandı. Önceki ekrana dönüp işleminizi tamamlayabilirsiniz.' : status.price ? 'Tek ödeme · Abonelik yok' : 'Satın alma bilgileri alınamadı. Daha sonra tekrar deneyebilir veya önceki satın alımınızı geri yükleyebilirsiniz.';
  } catch (_) {
    if (context !== billingContext) return;
    $('[data-action="purchase-multi-account"]').disabled = true;
    $('[data-action="purchase-multi-account"]').textContent = 'Satın alma şu anda kullanılamıyor';
    $('#purchase-status').textContent = 'Apple satın alma bilgilerine erişilemiyor. Bağlantınızı kontrol edip tekrar deneyin.';
  }
}
async function handlePurchase(restoring) {
  if (!billingContext || purchaseBusy) return;
  const context = billingContext;
  purchaseBusy = true;
  document.querySelectorAll('.modal [data-action]').forEach(button => { button.disabled = true; });
  $('#purchase-error').textContent = '';
  try {
    const status = restoring ? await device.restore() : await device.purchase();
    if (billingContext !== context) return;
    if (status.cancelled) $('#purchase-status').textContent = 'Satın alma iptal edildi. Kayıtlarınız değişmedi.';
    else if (status.pending) $('#purchase-status').textContent = 'Satın alma Apple onayı bekliyor. Onaydan sonra tekrar deneyebilirsiniz.';
    else if (status.isPro) { purchaseBusy = false; returnFromPaywall(); toast('Çoklu Hesap açıldı. İşleminizi tamamlayabilirsiniz.'); return; }
    else $('#purchase-status').textContent = restoring ? 'Bu Apple hesabında Çoklu Hesap satın alımı bulunamadı.' : 'Satın alma doğrulanamadı. Kayıtlarınız değişmedi.';
  } catch (error) {
    if (billingContext === context) $('#purchase-error').textContent = error.message || 'Satın alma tamamlanamadı. Daha sonra tekrar deneyin.';
  } finally {
    purchaseBusy = false;
    if (billingContext === context) {
      document.querySelectorAll('.modal [data-action]').forEach(button => { button.disabled = false; });
      // Obtain the actual Apple price again without inventing a fallback price.
      const message = $('#purchase-status').textContent;
      await refreshPurchaseStatus();
      if ($('#purchase-status') && message) $('#purchase-status').textContent = message;
    }
  }
}
function printReportHTML() {
  const txs = Core.filterTransactions(accountTransactions(activeAccount().id), filters), totals = Core.totals(txs);
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>${esc(activeAccount().name)}</title><style>body{font-family:-apple-system,sans-serif;color:#183c2a;font-size:12px;padding:20px}h1{font-size:22px}table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left;overflow-wrap:anywhere}td:last-child{text-align:right;white-space:nowrap}tr{break-inside:avoid}p{line-height:1.7}</style></head><body><h1>${esc(activeAccount().name)}</h1><p>Listelenen işlemler: ${txs.length}<br>Gelir: ${money(totals.income)} · Gider: ${money(totals.expense)} · Bakiye: ${money(totals.balance)}</p><table><thead><tr><th>Tarih</th><th>Cari / açıklama</th><th>Hesap</th><th>Tutar</th></tr></thead><tbody>${txs.map(tx => `<tr><td>${esc(dateText(tx.date))}</td><td>${esc(tx.customerName)}<br>${esc(tx.description)}</td><td>${esc(state.kasalar.find(k => k.id === tx.kasaId)?.name)}</td><td>${tx.type === 'income' ? '+' : '−'}${money(tx.amountCents)}</td></tr>`).join('')}</tbody></table></body></html>`;
}

function openModal(title, content, footer = '') {
  const alreadyOpen = Boolean($('#modal-root').firstElementChild);
  if (!alreadyOpen) modalTrigger = document.activeElement;
  if (modalCleanup) { modalCleanup(); modalCleanup = null; }
  $('#modal-root').innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1"><div class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button type="button" class="close-button" data-action="close-modal" aria-label="Pencereyi kapat">×</button></div><div class="modal-body">${content}</div>${footer ? `<div class="modal-footer">${footer}</div>` : ''}</section></div>`;
  document.body.classList.add('modal-open');
  document.dispatchEvent(new Event('kasa:render'));
  const focusTarget = $('.modal [autofocus]') || $('.modal');
  focusTarget.focus();
}
function closeModal() {
  if (billingContext) { if (!purchaseBusy) returnFromPaywall(); return; }
  if (modalCleanup) { modalCleanup(); modalCleanup = null; }
  $('#modal-root').replaceChildren();
  document.dispatchEvent(new Event('kasa:render'));
  pendingImport = null; importCheckpoint = false;
  document.body.classList.remove('modal-open');
  if (modalTrigger?.isConnected) modalTrigger.focus();
  else ($(`[data-tab="${currentTab}"]`) || $('#app')).focus();
  modalTrigger = null;
}
function accountModal(accountId = null, parentId = null) {
  const account = state.kasalar.find(k => k.id === accountId);
  const parent = account?.parentId || parentId || '';
  openModal(account ? 'Hesabı düzenle' : parent ? 'Alt hesap ekle' : 'Yeni ana hesap', `<form id="account-form" data-account-id="${esc(accountId || '')}" novalidate><div class="field"><label for="account-name">Hesap adı *</label><input id="account-name" name="account-name" autocomplete="off" maxlength="120" value="${esc(account?.name || '')}" required autofocus></div><div class="field"><label for="account-parent">Üst hesap</label><select id="account-parent" name="parent-account" data-searchable="Üst hesap"><option value="">Üst hesap yok (ana hesap)</option>${accountOptions(parent, accountId ? descendants(accountId) : new Set())}</select></div><label class="check-field"><input id="account-included" type="checkbox" ${account?.includeInParentTotals !== false ? 'checked' : ''}>Üst hesabın toplamına dahil et</label><p class="field-hint">Ana hesaplarda bu seçim kullanılmaz. Hariç tutulan alt hesabın kendi toplamı korunur.</p><p id="account-error" class="inline-error" role="alert" tabindex="-1"></p><div class="form-actions"><button type="button" class="secondary-button" data-action="close-modal">İptal</button><button type="submit" class="primary-button" data-save>${account ? 'Kaydet' : 'Hesabı oluştur'}</button></div></form>`);
}
async function saveAccount(form) {
  const name = $('#account-name').value.trim();
  const parentId = $('#account-parent').value || null;
  const includeInParentTotals = $('#account-included').checked;
  const accountId = form.dataset.accountId;
  const okay = await commit(next => {
    if (!name) throw new Error('Hesap adını yazın.');
    const existing = next.kasalar.find(k => k.id === accountId);
    if (accountId && !existing) throw new Error('Düzenlenen hesap artık bulunamıyor.');
    if (existing) Object.assign(existing, { name, parentId, includeInParentTotals });
    else {
      const account = { id: uid(), name, parentId, includeInParentTotals, createdAt: new Date().toISOString() };
      next.kasalar.push(account);
      if (!next.activeKasaId) next.activeKasaId = account.id;
    }
  }, { errorTarget: '#account-error' });
  if (okay) { closeModal(); toast(accountId ? 'Hesap güncellendi' : 'Hesap oluşturuldu'); }
}
function transactionModal(t) {
  const account = state.kasalar.find(k => k.id === t.kasaId);
  openModal('İşlem detayı', `<div class="detail-amount ${t.type}-text">${t.type === 'income' ? '+' : '−'}${money(t.amountCents)}</div><div class="detail-list">${[['Hesap', account?.name], ['Tür', t.type === 'income' ? 'Gelir' : 'Gider'], ['Tarih', dateText(t.date)], ['Cari / müşteri', t.customerName || '—'], ['Açıklama', t.description || '—']].map(([label, value]) => `<div class="detail-line"><span>${label}</span><strong>${esc(value)}</strong></div>`).join('')}</div>${t.attachments.length ? `<div class="attachment-list">${attachmentsHTML(t.attachments, false)}</div>` : ''}<div class="modal-actions"><button data-action="edit-transaction" data-id="${esc(t.id)}">✎ Düzenle</button><button class="blue" data-action="move-transaction" data-id="${esc(t.id)}">⇄ Taşı</button><button data-action="${t.archived?'restore-transaction':'archive-transaction'}" data-id="${esc(t.id)}">${t.archived?'Geri al':'Arşivle'}</button><button class="red" data-action="delete-transaction" data-id="${esc(t.id)}">⌫ Sil</button></div>`);
}
function editTransaction(t) {
  if (draft.dirty && !confirm('Açık taslak yerine bu işlem düzenlensin mi? Taslaktaki değişiklikler silinir.')) return;
  draft = { id: t.id, original: JSON.stringify(t), kasaId: t.kasaId, type: t.type, amount: Core.centsInput(t.amountCents), customerName: t.customerName, description: t.description, date: t.date, attachments: copyData(t.attachments), dirty: false };
  closeModal();
  currentTab = 'add';
  render();
  $('#form-amount').focus();
}
async function saveTransaction() {
  if (saving || filePending) return;
  for (const [id, field] of Object.entries(draftFields)) {
    const input = document.getElementById(id);
    if (input) draft[field] = input.value;
  }
  if (!draft.id) draft.kasaId = state.activeKasaId;
  const snapshot = copyData(draft);
  let amountCents;
  try {
    amountCents = Core.parseCents(snapshot.amount);
    if (!Core.validDate(snapshot.date)) throw new Error('Geçerli bir işlem tarihi seçin.');
    if (!state.kasalar.some(k => k.id === snapshot.kasaId)) throw new Error(snapshot.id ? 'Bu işlemin hesabı artık bulunamıyor. Güncel kaydı yeniden açın.' : 'Önce üst menüden aktif bir hesap seçin.');
  } catch (error) { showError(error, '#form-error'); return; }
  if (!snapshot.id && (snapshot.plannedMode || snapshot.frequency !== 'once' || snapshot.date > today())) {
    const plan={id:uid(),kasaId:snapshot.kasaId,type:snapshot.type,amountCents,title:(snapshot.description.trim() || snapshot.customerName.trim() || snapshot.category || (snapshot.type==='income'?'Planlı gelir':'Planlı gider')).slice(0,200),category:snapshot.category||'',customerName:snapshot.customerName.trim(),description:snapshot.description.trim(),attachments:snapshot.attachments,startDate:snapshot.date,endDate:snapshot.frequency==='once'?'':snapshot.planEnd||'',frequency:snapshot.frequency,settled:[]};
    if(await commit(next=>{next.plans=(next.plans||[]);next.plans.push(plan);},{render:false,errorTarget:'#form-error'})){draft=blankDraft(snapshot.kasaId);currentTab='projection';render();window.scrollTo({top:0,left:0,behavior:'auto'});toast('Plan kaydedildi');}return;
  }
  const okay = await commit(next => {
    const tx = { id: snapshot.id || uid(), kasaId: snapshot.kasaId, type: snapshot.type, amountCents,
      date: snapshot.date, customerName: snapshot.customerName.trim(), description: snapshot.description.trim(), attachments: snapshot.attachments, createdAt: new Date().toISOString() };
    if (snapshot.id) {
      const index = next.transactions.findIndex(t => t.id === snapshot.id);
      if (index < 0 || JSON.stringify(next.transactions[index]) !== snapshot.original) throw new Error('Bu işlem başka bir yerde değişti veya silindi. Taslağınız korundu. İşlemi yeniden açıp güncel kaydı kontrol edin.');
      tx.createdAt = next.transactions[index].createdAt;
      if(next.transactions[index].archived!==undefined)tx.archived=next.transactions[index].archived;
      next.transactions[index] = tx;
    } else next.transactions.push(tx);
    next.activeKasaId = snapshot.kasaId;
  }, { render: false, errorTarget: '#form-error' });
  if (!okay) return;
  draft = blankDraft(snapshot.kasaId);
  currentTab = 'list';
  render();
  $('#tab-content').focus({ preventScroll: true });
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  toast(snapshot.id ? 'Değişiklikler kaydedildi' : 'İşlem kaydedildi');
}
function moveModal(type, sourceId, deleting = false) {
  const tx = type === 'transaction' ? state.transactions.find(t => t.id === sourceId) : null;
  const source = state.kasalar.find(k => k.id === (tx ? tx.kasaId : sourceId));
  if (!source) return;
  if (state.kasalar.length < 2) { notice('İşlemleri taşımak için önce başka bir hesap oluşturun.'); return; }
  const count = tx ? 1 : state.transactions.filter(t => t.kasaId === source.id).length;
  openModal('İşlemleri başka hesaba taşı', `<p><strong>${esc(source.name)}</strong> hesabından ${count} işlem taşınacak.</p><p class="field-hint">İşlemlerin hesap bağlantısı değişir; yeni gelir veya gider oluşmaz. Alt hesapların işlemleri taşınmaz.</p><form id="move-form" data-kind="${type}" data-id="${esc(sourceId)}"><div class="field"><label for="move-target">Hedef hesap</label><select id="move-target" name="target-account" data-searchable="Hedef hesap">${accountOptions('', new Set([source.id]))}</select></div>${type === 'account' ? `<label class="check-field"><input type="checkbox" id="delete-source" ${deleting ? 'checked' : ''}>Taşıdıktan sonra kaynak hesabı sil</label><p class="field-hint">Kaynak silinirse alt hesapları bir üst seviyeye alınır.</p>` : ''}<p id="move-error" class="inline-error" role="alert" tabindex="-1"></p><button type="submit" class="primary-button" data-save>İşlemleri taşı</button></form>`);
}
function removeAccount(next, id) {
  const account = next.kasalar.find(k => k.id === id);
  if (!account) throw new Error('Hesap bulunamıyor.');
  next.kasalar = next.kasalar.filter(k => k.id !== id).map(k => k.parentId === id ? { ...k, parentId: account.parentId } : k);
  if (next.activeKasaId === id) next.activeKasaId = next.kasalar[0]?.id || null;
}
async function saveMove(form) {
  const target = $('#move-target').value, sourceId = form.dataset.id, type = form.dataset.kind;
  const deleting = Boolean($('#delete-source')?.checked);
  if (!confirm('Seçilen işlemler hedef hesaba taşınsın mı?' + (deleting ? ' Kaynak hesap da silinecek.' : ''))) return;
  const okay = await commit(next => {
    if (!next.kasalar.some(k => k.id === target)) throw new Error('Hedef hesap bulunamıyor.');
    if (type === 'transaction') {
      const tx = next.transactions.find(t => t.id === sourceId);
      if (!tx || tx.kasaId === target) throw new Error('Kaynak ve hedef hesapları kontrol edin.');
      tx.kasaId = target;
    } else {
      if (sourceId === target) throw new Error('Kaynak ve hedef aynı olamaz.');
      next.transactions.forEach(t => { if (t.kasaId === sourceId) t.kasaId = target; });
      if (deleting) removeAccount(next, sourceId);
    }
  }, { errorTarget: '#move-error' });
  if (okay) { closeModal(); toast('İşlemler taşındı'); }
}
async function downloadText(text, name, type = 'application/json') {
  if (device.isNative) { const result = type==='application/json'?await device.exportBackup(text,name):await device.exportAttachment({name,type,url:'data:'+type+';base64,'+btoa(Array.from(new TextEncoder().encode(text),b=>String.fromCharCode(b)).join(''))}); return result.status === 'shared'; }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
async function exportData() {
  if (loadError) { notice('Mevcut kayıt açılamadı. Önce ayarlardan ham kaydı indirin.', true); return; }
  const completed = await downloadText(JSON.stringify({ ...state, exportDate: new Date().toISOString() }, null, device.isNative ? 0 : 2), `kasa-pro-yedek-${today()}.json`);
  if (completed) toast(device.isNative ? 'Yedek paylaşımı tamamlandı' : 'Yedek indirmesi başlatıldı');
}
function settingsModal() {
  const chars = storedRaw?.length || 0;
  let oldRecovery = null;
  try { if (!device.isNative) oldRecovery = localStorage.getItem('kasa-pro-recovery-v1'); } catch (_) { /* Current recovery is still available. */ }
  openModal('Ayarlar ve yedekleme', `<div class="storage-info"><strong>${device.isNative ? 'Veriler bu cihazda saklanır' : 'Veriler yalnızca bu tarayıcıda saklanır'}</strong><p>${device.isNative ? 'Hesaplarınız ve belgeleriniz uygulamanın korumalı dosyasında saklanır. Uygulamayı silmek kayıtları silebilir; düzenli JSON yedeği alın.' : 'Hesaplar, işlemler ve belgeler için düzenli JSON yedeği alın. Tarayıcı verilerini temizlemek kayıtları siler.'}</p><small>Bu uygulamanın yaklaşık depolama kullanımı: ${(chars * 2 / 1024 / 1024).toFixed(2)} MB</small></div>
    <div class="settings-actions"><button class="tx-row" data-action="export-data"><span class="tx-icon income" aria-hidden="true">↓</span><span><strong>${device.isNative ? 'Yedeği paylaş / Dosyalara kaydet' : 'Yedek indir'}</strong><small>Hesaplar, işlemler ve belgeler</small></span></button>${device.isNative ? '<button class="tx-row" data-action="native-import"><span class="tx-icon income" aria-hidden="true">↑</span><span><strong>Dosyalardan yedek yükle</strong><small>Safari yedekleri de yüklenebilir</small></span></button>' : '<label class="tx-row import-label" for="import-input"><span class="tx-icon income" aria-hidden="true">↑</span><span><strong>Yedek yükle</strong><small>Önce kontrol edilir, sonra onayınızla yüklenir</small></span><input id="import-input" type="file" accept="application/json,.json"></label>'}${device.isNative ? '<button class="tx-row" data-action="open-multi-account"><span class="tx-icon income">＋</span><span><strong>Çoklu Hesap</strong><small>Tek seferlik satın alma · Satın alımları geri yükle</small></span></button>' : ''}<button class="tx-row" data-action="open-archive"><span class="tx-icon">▤</span><span><strong>Arşiv</strong><small>Arşivlenen kayıtları geri al</small></span></button><button class="tx-row" data-action="print-projection"><span class="tx-icon">▥</span><span><strong>Projeksiyon raporu</strong><small>Grafik ve dönem tablosunu yazdır / PDF</small></span></button><button class="tx-row" data-action="print-data"><span class="tx-icon" aria-hidden="true">▣</span><span><strong>İşlem listesini yazdır</strong><small>Seçili hesap ve mevcut filtreler</small></span></button><a class="tx-row legal-link" href="https://fevzicakmak.github.io/BHU/privacy.html" target="_blank" rel="noopener"><span class="tx-icon" aria-hidden="true">◇</span><span><strong>Gizlilik politikası</strong><small>Verilerinizin kullanımı ve saklanması</small></span></a><a class="tx-row legal-link" href="https://fevzicakmak.github.io/BHU/support.html" target="_blank" rel="noopener"><span class="tx-icon" aria-hidden="true">?</span><span><strong>Yardım ve destek</strong><small>Yedekleme ve satın alma desteği</small></span></a>${recoveryRaw || oldRecovery ? '<button class="tx-row" data-action="download-recovery"><span class="tx-icon" aria-hidden="true">↶</span><span><strong>Önceki / ham kaydı indir</strong><small>Geçiş öncesindeki özgün veri</small></span></button>' : ''}</div><p id="settings-error" class="inline-error" role="alert" tabindex="-1"></p>`);
}
async function inspectImport(file) {
  if (!file) return;
  try {
    if (file.size > 25 * 1024 * 1024) throw new Error('Yedek dosyası 25 MB sınırını aşıyor.');
    const text = await file.text();
    const data = JSON.parse(text);
    const loaded = Core.normalizeState(data);
    pendingImport = loaded; importCheckpoint = false;
    const legacy = data.version !== 2;
    const rounded = legacy ? data.transactions.filter(t => Math.abs(t.amount - Core.roundCents(t.amount) / 100) > 1e-8).length : 0;
    openModal('Yedeği kontrol edin', `<div class="detail-list"><div class="detail-line"><span>Hesap</span><strong>${loaded.kasalar.length}</strong></div><div class="detail-line"><span>İşlem</span><strong>${loaded.transactions.length}</strong></div><div class="detail-line"><span>Planlı işlem</span><strong>${(loaded.plans||[]).length}</strong></div><div class="detail-line"><span>Arşiv kayıtları</span><strong>${[...loaded.transactions,...(loaded.plans||[])].filter(t=>t.archived).length}</strong></div><div class="detail-line"><span>Belge</span><strong>${[...loaded.transactions,...(loaded.plans||[])].reduce((n,t)=>n+(t.attachments||[]).length,0)}</strong></div></div><p>Mevcut kayıtlar bu yedekle değiştirilecek. Devam etmeden önce mevcut kaydın yedeğini indirin.</p>${legacy ? `<p class="field-hint">Eski sürüm yedeği yeni biçime dönüştürülecek.${rounded ? ` ${rounded} tutar en yakın kuruşa yuvarlanacak.` : ''}</p>` : ''}<button class="secondary-button" data-action="backup-before-import">${loadError ? 'Mevcut ham kaydı indir' : 'Mevcut veriyi yedekle'}</button><p id="import-checkpoint-status" class="field-hint" role="status"></p><p id="import-error" class="inline-error" role="alert" tabindex="-1"></p>`, '<button class="secondary-button" data-action="close-modal">İptal</button><button class="danger-button" data-action="confirm-import" data-save disabled>Yedeği yükle</button>');
  } catch (error) { pendingImport = null; showError(error instanceof SyntaxError ? new Error('Dosya geçerli bir JSON yedeği değil.') : error, '#settings-error'); }
}
function calculatorModal() {
  calc = { display: '0', previous: null, operation: null, overwrite: false };
  openModal('Hesap makinesi', `<output id="calc-display" class="calculator-display" aria-live="polite">0,00</output><div class="keypad">${['C', '⌫', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', ',', '='].map((key, i) => `<button type="button" class="${i === 16 ? 'wide' : ''} ${[3, 7, 11, 15, 18].includes(i) ? 'op' : ''}" data-calc="${key}">${key}</button>`).join('')}</div><p id="calc-error" class="inline-error" role="alert" tabindex="-1"></p><button class="primary-button" data-action="use-calculator">Tutarı forma aktar</button>`);
}
function evaluate(a, b, op) {
  a = Number(a); b = Number(b);
  const result = op === '+' ? a + b : op === '−' ? a - b : op === '×' ? a * b : b === 0 ? NaN : a / b;
  return Number.isFinite(result) && Math.abs(result) <= Core.MAX_CENTS / 100 ? String(Number(result.toPrecision(15))) : 'Hata';
}
function calculatorDisplay(value) {
  if (value === 'Hata') return value;
  if (!/^-?\d+(?:\.\d*)?$/.test(value)) return new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 15 }).format(Number(value));
  const [whole, fraction = ''] = value.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + fraction.padEnd(2, '0');
}
function calculatorAction(key) {
  if (key === 'C') calc = { display: '0', previous: null, operation: null, overwrite: false };
  else if (key === '⌫') { calc.display = calc.overwrite || calc.display === 'Hata' ? '0' : calc.display.slice(0, -1) || '0'; calc.overwrite = false; }
  else if (key === '%') { calc.display = String(Number(calc.display) / 100); calc.overwrite = true; }
  else if (['+', '−', '×', '÷'].includes(key)) {
    if (calc.previous !== null && !calc.overwrite) calc.display = evaluate(calc.previous, calc.display, calc.operation);
    calc.previous = calc.display; calc.operation = key; calc.overwrite = true;
  } else if (key === '=') {
    if (calc.previous !== null && !calc.overwrite) { calc.display = evaluate(calc.previous, calc.display, calc.operation); calc.previous = null; calc.operation = null; calc.overwrite = true; }
  } else {
    const char = key === ',' ? '.' : key;
    if (calc.overwrite || calc.display === 'Hata') { calc.display = char === '.' ? '0.' : char; calc.overwrite = false; }
    else if (char !== '.' || !calc.display.includes('.')) calc.display = calc.display === '0' && char !== '.' ? char : calc.display.length < 18 ? calc.display + char : calc.display;
  }
  $('#calc-display').textContent = calculatorDisplay(calc.display);
  $('#calc-error').textContent = '';
}
function setDraftField(field, value) { draft[field] = value; draft.dirty = true; updateSaveButtons(); }
function preserveFocusRender() {
  const el = document.activeElement;
  const id = el?.id;
  const start = el && ['text', 'search'].includes(el.type) ? el.selectionStart : null;
  const end = el && ['text', 'search'].includes(el.type) ? el.selectionEnd : null;
  render();
  const replacement = id ? document.getElementById(id) : null;
  if (replacement) { replacement.focus({ preventScroll: true }); if (start !== null) replacement.setSelectionRange(start, end); }
}
async function readAttachments(files) {
  const currentDraft = draft;
  if (filePending) return;
  filePending = true;
  updateSaveButtons();
  try {
    const list = [...files];
    if (currentDraft.attachments.length + list.length > 20) throw new Error('Bir işleme en fazla 20 belge eklenebilir.');
    if (list.some(file => file.size > Core.MAX_FILE_BYTES)) throw new Error('Yeni dosyalar en fazla 1 MB olabilir. Daha küçük bir dosya seçin.');
    if (list.some(file => !Core.MIME_TYPES.has(file.type || 'application/octet-stream'))) throw new Error('Dosya türü desteklenmiyor. SVG ve HTML eklenemez.');
    const total = [...(state.plans||[]).flatMap(p=>p.attachments||[]), ...state.transactions.filter(t => t.id !== currentDraft.id).flatMap(t => t.attachments), ...currentDraft.attachments, ...list].reduce((sum, file) => sum + file.size, 0);
    if (total > 2 * 1024 * 1024) throw new Error('Yeni ekler için toplam belge sınırı 2 MB. Önce yedek alın ve gereksiz belgeleri kaldırın.');
    const added = [];
    for (const file of list) {
      const url = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = () => reject(new Error('Dosya okunamadı. Yeniden seçin.'));
        reader.readAsDataURL(file);
      });
      added.push(Core.attachment({ id: uid(), name: file.name, size: file.size, type: file.type || 'application/octet-stream', url }));
    }
    if (draft !== currentDraft) return;
    currentDraft.attachments.push(...added); currentDraft.dirty = true;
    if ($('#form-attachments')) $('#form-attachments').innerHTML = attachmentsHTML(draft.attachments, true);
    if ($('#file-error')) $('#file-error').textContent = '';
  } catch (error) { showError(error, '#file-error'); }
  finally { filePending = false; if ($('#file-input')) $('#file-input').value = ''; updateSaveButtons(); }
}

async function handleAction(button) {
  const action = button.dataset.action, id = button.dataset.id || button.dataset.accountId;
  if (action === 'entry-once' || action === 'entry-recurring') { if (draft.id) return; draft.plannedMode=action==='entry-recurring'; setDraftField('frequency', action==='entry-once'?'once':draft.frequency==='once'?'monthly':draft.frequency); render(); }
  else if (action === 'add-plan') planModal(null, draft.type);
  else if (action === 'new-projection-plan') planModal(null, button.dataset.type);
  else if (action === 'edit-plan') planModal(id);
  else if (action === 'open-archive') archiveModal();
  else if (['archive-plan','restore-plan','archive-transaction','restore-transaction'].includes(action)) { const isPlan=action.endsWith('plan'), archived=action.startsWith('archive'); if(await commit(next=>{const item=(isPlan?next.plans||[]:next.transactions).find(x=>x.id===id);if(!item)throw Error('Kayıt bulunamadı.');item.archived=archived;})){closeModal();if(!archived)archiveModal();toast(archived?'Kayıt arşivlendi':'Kayıt arşivden çıkarıldı');} }
  else if (action === 'delete-plan') { if (confirm('Bu plan silinsin mi? Gerçekleşmiş işlemler korunur.') && await commit(next => { next.plans = (next.plans || []).filter(p => p.id !== id); })) toast('Plan silindi'); }
  else if (action === 'settle-plan') await settlePlan(id, button.dataset.date);
  else if (action === 'toggle-filters') { filterExpanded = !filterExpanded; preserveFocusRender(); }
  else if (action === 'clear-filters') { filters = emptyFilters(); render(); $('#search-input')?.focus(); }
  else if (action === 'quick-date') {
    const now = today();
    filters.startDate = button.dataset.range === 'today' ? now : button.dataset.range === 'month' ? `${now.slice(0, 7)}-01` : '';
    filters.endDate = button.dataset.range === 'all' ? '' : now;
    render();
  } else if (action === 'open-flow') { currentTab = 'network'; closeAccountMenu(); render(); }
  else if (action === 'open-settings') settingsModal();
  else if (action === 'toggle-account-menu') {
    const menu = $('#account-menu'); menu.classList.toggle('hidden');
    $('#account-menu-button').setAttribute('aria-expanded', String(!menu.classList.contains('hidden')));
    if (!menu.classList.contains('hidden')) { menu.innerHTML = accountMenuHTML(); menu.querySelector('button')?.focus(); }
  } else if (action === 'add-account') accountModal(null, button.dataset.parentId);
  else if (action === 'edit-account') accountModal(id);
  else if (action === 'close-modal') { if (!saving) closeModal(); }
  else if (action === 'delete-account') {
    const account = state.kasalar.find(k => k.id === id);
    if (!account) return;
    if ((state.plans || []).some(p => p.kasaId === id)) { notice('Bu hesabın planları var. Önce planları düzenleyin, başka hesaba taşıyın veya silin.'); return; }
    if (state.transactions.some(t => t.kasaId === id)) { moveModal('account', id, true); return; }
    if (confirm(`“${account.name}” hesabı silinsin mi? Alt hesapları bir üst seviyeye alınır.`) && await commit(next => removeAccount(next, id))) toast('Hesap silindi');
  } else if (action === 'edit-transaction') {
    const tx = state.transactions.find(t => t.id === id); if (tx) editTransaction(tx);
  } else if (action === 'delete-transaction') {
    if (confirm('Bu işlem kalıcı olarak silinsin mi?') && await commit(next => { next.transactions = next.transactions.filter(t => t.id !== id); })) { closeModal(); toast('İşlem silindi'); }
  } else if (action === 'move-transaction') moveModal('transaction', id);
  else if (action === 'move-account-transactions') moveModal('account', id);
  else if (action === 'reset-draft') {
    if (draft.dirty && !confirm('Kaydedilmemiş değişiklikler silinsin mi?')) return;
    draft = blankDraft(state.activeKasaId); render(); $('#form-amount')?.focus();
  } else if (action === 'form-date') {
    const date = new Date(); date.setDate(date.getDate() + Number(button.dataset.offset));
    setDraftField('date', Core.localDate(date)); render();
  } else if (action === 'open-calculator') calculatorModal();
  else if (action === 'use-calculator') {
    if (calc.previous !== null && !calc.overwrite) calculatorAction('=');
    const result = Number(calc.display);
    if (!Number.isFinite(result) || result <= 0 || result > Core.MAX_CENTS / 100) { showError(new Error('Geçerli, pozitif bir sonuç hesaplayın.'), '#calc-error'); return; }
    const rounded = Core.roundCents(result);
    if (rounded <= 0) { showError(new Error('Sonuç en az 0,01 TL olmalı.'), '#calc-error'); return; }
    setDraftField('amount', Core.formatMoneyInput(Core.centsInput(rounded)).value);
    closeModal(); if ($('#form-amount')) { $('#form-amount').value = draft.amount; $('#form-amount').focus(); }
    toast('Sonuç en yakın kuruşa yuvarlanarak aktarıldı');
  } else if (action === 'export-data') await exportData();
  else if (action === 'native-import') {
    const selected = await device.importBackup();
    if (selected.status === 'selected') await inspectImport(new File([selected.data], selected.fileName || 'yedek.json', { type: 'application/json' }));
  } else if (action === 'open-multi-account') showMultiAccountPaywall();
  else if (action === 'purchase-multi-account') await handlePurchase(false);
  else if (action === 'restore-purchases') await handlePurchase(true);
  else if (action === 'retry-purchase-status') await refreshPurchaseStatus();
  else if (action === 'download-recovery') {
    let raw = recoveryRaw;
    try { raw ||= localStorage.getItem('kasa-pro-recovery-v1'); } catch (_) { /* In-memory original is preferred. */ }
    if (raw) await downloadText(raw, `kasa-pro-ham-kayit-${today()}.json`);
  } else if (action === 'backup-before-import') {
    const checkpoint = await downloadText(storedRaw || JSON.stringify(state, null, 2), `kasa-pro-yukleme-oncesi-${today()}.json`);
    if (!checkpoint) return;
    importCheckpoint = true;
    $('#import-checkpoint-status').textContent = device.isNative ? 'Yedek paylaşımı tamamlandı. Dosyanızı sakladıktan sonra devam edin.' : 'İndirme başlatıldı. Dosyanızı sakladıktan sonra yedeği yükleyin.';
    updateSaveButtons();
  } else if (action === 'confirm-import' && pendingImport && importCheckpoint) {
    if (draft.dirty && !confirm('Kaydedilmemiş işlem taslağı da silinecek. Yedek yüklensin mi?')) return;
    const loaded = pendingImport;
    if (await commit(next => Object.assign(next, { plans: [], ...loaded }), { recovery: true, importing: true, render: false, errorTarget: '#import-error' })) {
      draft = blankDraft(state.activeKasaId); filters = emptyFilters(); currentTab = 'network';
      $('#notice').classList.add('hidden'); closeModal(); render(); toast('Yedek doğrulanarak yüklendi');
    }
  } else if (action === 'print-projection') {
    if(!activeAccount())return;closeModal();currentTab='projection';render();if(device.isNative)await device.printReport(projectionReportHTML(),activeAccount().name+' projeksiyon');else window.print();
  } else if (action === 'share-projection') {
    if(!activeAccount())return;const f=currentForecast();const rows=['Dönem;Gelir (TL);Gider (TL);Bakiye (TL)',...f.rows.map(r=>[r.end,...[r.income,r.expense,r.balance].map(v=>(v/100).toFixed(2).replace('.',','))].join(';'))];await downloadText('\uFEFF'+rows.join('\n'),'BHU-projeksiyon-'+today()+'.csv','text/csv');
  } else if (action === 'print-data') {
    if (!activeAccount()) { notice('Önce bir hesap seçin.'); return; }
    closeModal(); currentTab = 'list'; render();
    if (device.isNative) await device.printReport(printReportHTML(), activeAccount().name); else window.print();
  } else if (action === 'reload-data') await reloadExternalData();
}
function closeAccountMenu() { $('#account-menu').classList.add('hidden'); $('#account-menu-button').setAttribute('aria-expanded', 'false'); }
async function selectAccount(id) {
  if (!state.kasalar.some(k => k.id === id)) return;
  if (await commit(next => { next.activeKasaId = id; }, { render: false })) {
    if (!draft.id) draft.kasaId = id;
    closeAccountMenu(); render();
    if (currentTab === 'add' && draft.kasaId !== id) toast('Düzenlenen işlem kendi hesabında korunur.');
  }
}
async function reloadExternalData() {
  try {
    const result = await device.load();
    const raw = result.raw, loaded = result.state;
    state = loaded; storedRaw = raw; externalChange = false; loadError = '';
    if (!draft.dirty && !draft.id) draft = blankDraft(state.activeKasaId);
    render(); toast('Güncel veriler yüklendi; açık taslağınız korundu');
  } catch (error) { showError(new Error(`Güncel kayıt açılamadı: ${error.message}`)); }
}

document.addEventListener('click', async event => {
  const target = event.target.closest('button, [data-tab]');
  if (!target || target.disabled) { if (!event.target.closest('#account-menu, #account-menu-button')) closeAccountMenu(); return; }
  try {
    if (target.dataset.action) { await handleAction(target); return; }
    if (target.dataset.tab) {
      currentTab = target.dataset.tab;
      if (currentTab === 'add' && !draft.kasaId) draft.kasaId = state.activeKasaId;
      render(); return;
    }
    if (target.dataset.selectAccount) { await selectAccount(target.dataset.selectAccount); return; }
    if (target.dataset.txId) {
      const tx = state.transactions.find(t => t.id === target.dataset.txId); if (tx) transactionModal(tx); return;
    }
    if (target.dataset.filterType) { filters.type = target.dataset.filterType; render(); return; }
    if (target.dataset.groupBy) { groupBy = target.dataset.groupBy; render(); return; }
    if (target.dataset.formType) {
      setDraftField('type', target.dataset.formType); draft.category='';
      render(); $(`[data-form-type="${draft.type}"]`)?.focus(); return;
    }
    if (target.dataset.description) { setDraftField('description', target.dataset.description); $('#form-description').value = draft.description; return; }
    if(target.dataset.removePlanFile){if(planFilesPending||saving)return;planFiles=planFiles.filter(a=>a.id!==target.dataset.removePlanFile);$('#plan-files').innerHTML=attachmentsHTML(planFiles,true).replaceAll('data-remove-attachment','data-remove-plan-file');return;}
    if (target.dataset.removeAttachment) {
      setDraftField('attachments', draft.attachments.filter(a => a.id !== target.dataset.removeAttachment));
      $('#form-attachments').innerHTML = attachmentsHTML(draft.attachments, true); return;
    }
    if (target.dataset.downloadAttachment) {
      const file = [...state.transactions.flatMap(t => t.attachments),...(state.plans||[]).flatMap(p=>p.attachments||[])].find(a => a.id === target.dataset.downloadAttachment);
      if (file) {
        if (device.isNative) { await device.exportAttachment(file); return; }
        // Download as a Blob, never navigate to user-supplied document URLs.
        const base64 = file.url.slice(file.url.indexOf(',') + 1), decoded = atob(base64);
        const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        const link = document.createElement('a'); link.href = url; link.download = file.name; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      return;
    }
    if (target.dataset.calc) calculatorAction(target.dataset.calc);
  } catch (error) { showError(error); }
});
document.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    if (event.target.id === 'plan-form') await savePlan(event.target);
    if (event.target.id === 'projection-form') refreshProjection();
    if (event.target.id === 'transaction-form') await saveTransaction();
    if (event.target.id === 'account-form') await saveAccount(event.target);
    if (event.target.id === 'move-form') await saveMove(event.target);
  } catch (error) { showError(error); }
});
const draftFields = { 'form-amount': 'amount', 'form-customer': 'customerName', 'form-description': 'description', 'form-date': 'date', 'entry-frequency':'frequency', 'entry-plan-end':'planEnd', 'entry-category':'category' };
const filterFields = { 'search-input': 'searchText', 'start-date': 'startDate', 'end-date': 'endDate', 'min-amount': 'minAmount', 'max-amount': 'maxAmount' };
const moneyInputError = 'Tutarı 1.234,56 biçiminde, en fazla iki kuruş hanesiyle yazın.';
function isMoneyInput(input) { return input instanceof HTMLInputElement && input.hasAttribute('data-money-input'); }
function normalizeMoneyInput(input) {
  const formatted = Core.formatMoneyInput(input.value, input.selectionStart, input.selectionEnd);
  if (formatted.accepted) {
    input.value = formatted.value;
    input.setSelectionRange(formatted.selectionStart, formatted.selectionEnd);
    input.removeAttribute('aria-invalid');
    if ($('#form-error')?.textContent === moneyInputError) $('#form-error').textContent = '';
  } else {
    input.setAttribute('aria-invalid', 'true');
    if (input.id === 'form-amount') $('#form-error').textContent = moneyInputError;
  }
  return formatted.accepted;
}
function applyMoneyInput(input, formatted) {
  input.value = formatted.value;
  input.setSelectionRange(formatted.selectionStart, formatted.selectionEnd);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
document.addEventListener('beforeinput', event => {
  const input = event.target;
  if (!isMoneyInput(input) || event.isComposing || !event.cancelable) return;
  if (!['insertText', 'insertReplacementText', 'deleteContentBackward', 'deleteContentForward', 'deleteByCut'].includes(event.inputType)) return;
  const formatted = Core.editMoneyInput(input.value, input.selectionStart, input.selectionEnd, { inputType: event.inputType, data: event.data });
  // Invalid input remains visible and fails validation; never save an older
  // amount after silently discarding what the user tried to enter.
  if (!formatted.accepted) return;
  event.preventDefault();
  applyMoneyInput(input, formatted);
}, true);
document.addEventListener('paste', event => {
  const input = event.target;
  if (!isMoneyInput(input) || !event.clipboardData || !event.cancelable) return;
  const data = event.clipboardData.getData('text/plain');
  const start = input.selectionStart, end = input.selectionEnd;
  const formatted = Core.editMoneyInput(input.value, start, end, { inputType: 'insertFromPaste', data });
  event.preventDefault();
  if (formatted.accepted) applyMoneyInput(input, formatted);
  else {
    // Keep malformed text complete and visible. Native maxlength truncation
    // could otherwise turn a rejected paste into a different valid amount.
    const value = input.value.slice(0, start) + data + input.value.slice(end);
    applyMoneyInput(input, { value, selectionStart: start + data.length, selectionEnd: start + data.length });
  }
});
document.addEventListener('compositionend', event => {
  if (isMoneyInput(event.target)) event.target.dispatchEvent(new Event('input', { bubbles: true }));
});
document.addEventListener('input', event => {
  const el = event.target;
  if (el.id === 'projection-count') { refreshProjection(); return; }
  if (isMoneyInput(el) && !event.isComposing) normalizeMoneyInput(el);
  if (draftFields[el.id]) setDraftField(draftFields[el.id], el.value);
  if (filterFields[el.id]) { filters[filterFields[el.id]] = el.value; preserveFocusRender(); }
});
document.addEventListener('change', async event => {
  const el = event.target;
  if (el.id === 'projection-group') { refreshProjection(true); return; }
  if (el.id === 'projection-count') { refreshProjection(); return; }
  if (draftFields[el.id]) {
    setDraftField(draftFields[el.id], el.value);
    if (el.id === 'form-date' || el.id === 'entry-frequency') { if(el.id==='entry-frequency'){draft.plannedMode=true;if(el.value==='once')draft.planEnd='';} render(); return; }
    if (el.id === 'form-customer') refreshEntrySuggestions();
  }
  if (el.id === 'plan-file-input') await readPlanFiles(el.files);
  if (el.id === 'file-input') await readAttachments(el.files);
  if (el.id === 'import-input') { importCheckpoint = false; await inspectImport(el.files[0]); if (el.isConnected) el.value = ''; }
});
document.addEventListener('keydown', event => {
  const modal = $('.modal');
  if (event.key === 'Escape') {
    if (modal) { event.preventDefault(); if (!saving && !purchaseBusy) closeModal(); }
    else { closeAccountMenu(); $('#account-menu-button').focus(); }
    return;
  }
  if (modal && event.key === 'Tab') {
    const elements = [...modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')].filter(el => el.tabIndex >= 0 && el.getClientRects().length);
    if (!elements.length) { event.preventDefault(); modal.focus(); return; }
    const first = elements[0], last = elements[elements.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === modal)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || document.activeElement === modal)) { event.preventDefault(); first.focus(); }
  }
  if (modal && $('#calc-display') && !event.ctrlKey && !event.metaKey) {
    const mapped = { '*': '×', '/': '÷', '-': '−', '.': ',', Enter: '=', Backspace: '⌫', Delete: 'C' }[event.key] || event.key;
    if (/^\d$/.test(mapped) || ['×', '÷', '−', '+', ',', '=', '⌫', 'C', '%'].includes(mapped)) { event.preventDefault(); calculatorAction(mapped); }
  }
  if (!modal && currentTab === 'add' && (event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); saveTransaction(); }
});
window.addEventListener('storage', event => {
  if (device.isNative || (event.key !== STORAGE_KEY && event.key !== null)) return;
  try { externalChange = localStorage.getItem(STORAGE_KEY) !== storedRaw; updateSyncBanner(); } catch (error) { showError(error); }
});
window.addEventListener('beforeunload', event => { if (draft.dirty || filePending || saving) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('error', event => { console.error(event.error); notice('Beklenmeyen bir hata oluştu. Kaydedilmemiş alanları kontrol edin; gerekirse yedek alın.', true); });
window.addEventListener('unhandledrejection', event => { console.error(event.reason); showError(new Error('İşlem tamamlanamadı. Kaydedilmemiş alanlarınızı kontrol edin.')); });

let projectionCount=6;
let projectionGroup='monthly';
const frequencyLabels={once:'Tek seferlik',weekly:'Haftalık',monthly:'Aylık',quarterly:'3 ayda bir',yearly:'Yıllık'};
const planCategories={income:['Maaş','Kira geliri','Banka / faiz geliri','Açık alacak','Periyodik alacak','Satış / hizmet','Emekli maaşı','Diğer'],expense:['Kira','Açık borç','Periyodik borç / taksit','Ortalama fatura','Eğitim','Maaş ödemesi','Vergi / SGK','Kredi','Sigorta','Abonelik','Diğer']};
let planFiles=[],planFilesPending=false,planEditToken=null;
async function readPlanFiles(files){
  if(planFilesPending||saving)return;
  const token=planEditToken, input=$('#plan-file-input'), id=$('#plan-form')?.dataset.id;
  planFilesPending=true;filePending=true;updateSaveButtons();
  try{
    const list=[...files];
    if(planFiles.length+list.length>20)throw Error('En fazla 20 belge eklenebilir.');
    if(list.some(f=>f.size>Core.MAX_FILE_BYTES||!Core.MIME_TYPES.has(f.type||'application/octet-stream')))throw Error('Dosya türü veya boyutu desteklenmiyor (en fazla 1 MB).');
    const total=[...state.transactions.flatMap(t=>t.attachments),...(state.plans||[]).filter(p=>p.id!==id).flatMap(p=>p.attachments||[]),...planFiles,...list].reduce((n,f)=>n+f.size,0);
    if(total>2*1024*1024)throw Error('Toplam belge sınırı 2 MB.');
    const added=[];
    for(const f of list){const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reader.onabort=()=>reject(Error('Dosya okunamadı.'));reader.readAsDataURL(f);});added.push(Core.attachment({id:uid(),name:f.name,size:f.size,type:f.type||'application/octet-stream',url}));}
    if(token===planEditToken&&$('#plan-files')){planFiles.push(...added);$('#plan-files').innerHTML=attachmentsHTML(planFiles,true).replaceAll('data-remove-attachment','data-remove-plan-file');}
  }catch(error){if(token===planEditToken)showError(error,'#plan-error');}
  finally{planFilesPending=false;filePending=false;if(input?.isConnected)input.value='';updateSaveButtons();}
}
function planModal(id, type='income') {
  const p=(state.plans||[]).find(x=>x.id===id);
  if(id&&!p)return;
  type=p?.type||type;
  planFiles=copyData(p?.attachments||[]);planEditToken=uid();
  const cats=[...new Set([...(planCategories[type]||planCategories.income),...(p?.category?[p.category]:[])])];
  openModal(p?'Planı düzenle':type==='income'?'Planlı gelir':'Planlı gider', `<form id="plan-form" data-id="${esc(id||'')}" data-type="${esc(type)}"><div class="field"><label for="plan-title">Plan adı</label><input id="plan-title" maxlength="200" required value="${esc(p?.title||'')}" placeholder="Örn. kira, maaş, kredi"></div><div class="field"><label for="plan-category">Kategori</label><select id="plan-category"><option value="">Seçiniz</option>${cats.map(c=>`<option ${p?.category===c?'selected':''}>${esc(c)}</option>`).join('')}</select></div><div class="field"><label for="plan-customer">Cari / müşteri</label><input id="plan-customer" maxlength="200" value="${esc(p?.customerName||'')}"></div><div class="field"><label for="plan-description">Açıklama</label><input id="plan-description" maxlength="2000" value="${esc(p?.description||'')}"></div><div class="field"><label for="plan-account">Hesap</label><select id="plan-account">${accountOptions(p?.kasaId||state.activeKasaId)}</select></div><div class="field"><label for="plan-amount">Her dönem tutarı (₺)</label><input id="plan-amount" data-money-input inputmode="decimal" required value="${p?esc(Core.centsInput(p.amountCents)):''}" placeholder="0,00"></div><div class="field"><label for="plan-start">İlk vade</label><input id="plan-start" type="date" required value="${esc(p?.startDate||today())}"></div><div class="field"><label for="plan-frequency">Tekrar sıklığı</label><select id="plan-frequency">${Object.entries(frequencyLabels).map(([k,v])=>`<option value="${k}" ${p?.frequency===k?'selected':''}>${v}</option>`).join('')}</select></div><div class="field"><label for="plan-end">Son vade (isteğe bağlı)</label><input id="plan-end" type="date" value="${esc(p?.endDate||'')}"></div><div class="field"><label for="plan-file-input">Belge / fotoğraf ekle</label><input id="plan-file-input" type="file" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt"><div id="plan-files">${attachmentsHTML(planFiles,true).replaceAll('data-remove-attachment','data-remove-plan-file')}</div></div><p class="field-hint">Planlar gerçekleşene kadar bugünkü kasayı değiştirmez. Değişken faturalar için tahmini tutar girin.</p><p id="plan-error" class="inline-error" role="alert" tabindex="-1"></p><button class="primary-button" data-save type="submit">Planı kaydet</button></form>`);
}
async function savePlan(form) {
  if(saving||filePending||planFilesPending)return;
  try {
    const old=(state.plans||[]).find(p=>p.id===form.dataset.id);
    if(form.dataset.id&&!old)throw Error('Plan artık bulunamıyor.');
    const p={id:old?.id||uid(),kasaId:$('#plan-account').value,type:form.dataset.type,title:$('#plan-title').value.trim(),category:$('#plan-category').value,customerName:$('#plan-customer').value.trim(),description:$('#plan-description').value.trim(),attachments:copyData(planFiles),archived:old?.archived||false,amountCents:Core.parseCents($('#plan-amount').value),startDate:$('#plan-start').value,frequency:$('#plan-frequency').value,endDate:$('#plan-frequency').value==='once'?'':$('#plan-end').value,settled:old?.settled||[]};
    if(await commit(next=>{if(old&&!next.plans?.some(x=>x.id===old.id&&JSON.stringify(x)===JSON.stringify(old)))throw Error('Plan değişmiş; yeniden açın.');next.plans=(next.plans||[]).filter(x=>x.id!==p.id);next.plans.push(p);},{render:false,errorTarget:'#plan-error'})){closeModal();currentTab='projection';render();toast('Plan kaydedildi');}
  }catch(error){showError(error,'#plan-error');}
}
async function settlePlan(id,date) {
  const p=(state.plans||[]).find(x=>x.id===id);
  if(!p||p.archived||date>today()||!Core.planOccurrences(p,date,date).length)return;
  const raw=prompt('Gerçekleşen tutar (₺):',Core.centsInput(p.amountCents));
  if(raw===null)return;
  try {
    const amountCents=Core.parseCents(raw);
    if(!confirm('Bu vadeyi bugünkü gerçek kasa hareketi olarak kaydetmek istiyor musunuz?'))return;
    if(await commit(next=>{
      const live=next.plans.find(x=>x.id===id);
      if(!live||!Core.planOccurrences(live,date,date).length)throw new Error('Bu vade zaten gerçekleşmiş.');
      live.settled.push(date);
      next.transactions.push({id:uid(),kasaId:live.kasaId,type:live.type,amountCents,date:today(),customerName:live.customerName||'',description:live.description||live.title,attachments:[],createdAt:new Date().toISOString()});
    }))toast('Gerçekleşen işlem kaydedildi');
  }catch(error){showError(error);}
}
function forecastChart(forecast) {
  const rows=forecast.rows, count=rows.length, stride=Math.max(1,Math.ceil(count/36)), groups=[];
  for(let i=0;i<count;i+=stride){
    const chunk=rows.slice(i,i+stride), last=chunk[chunk.length-1];
    groups.push({end:last.end,income:Core.safeSum(chunk.map(r=>r.income)),expense:Core.safeSum(chunk.map(r=>r.expense)),balance:last.balance});
  }
  const W=Math.max(330,groups.length*55+60), H=224, left=58,right=W-12,top=15,bottom=177;
  const high=Math.max(1,forecast.opening,...groups.flatMap(r=>[r.income,r.balance])), low=Math.min(0,forecast.opening,forecast.minBalance,...groups.map(r=>-r.expense));
  const y=v=>bottom-(v-low)/(high-low)*(bottom-top), step=(right-left)/groups.length, x=i=>left+(i+.5)*step, bar=Math.min(13,step*.22), zero=y(0);
  const compact=v=>new Intl.NumberFormat('tr-TR',{notation:'compact',maximumFractionDigits:1}).format(v/100);
  const path=[[left,y(forecast.opening)],...groups.map((r,i)=>[x(i),y(r.balance)])].map(([a,b])=>a.toFixed(1)+','+b.toFixed(1)).join(' ');
  const ticks=Array.from({length:5},(_,i)=>low+(high-low)*i/4);
  return `<div class="forecast-legend"><span><i class="legend-income"></i>Gelir</span><span><i class="legend-expense"></i>Gider</span><span><i class="legend-balance"></i>Bakiye</span></div><div class="forecast-chart-scroll" tabindex="0" aria-label="Nakit akışı grafiği; yatay kaydırılabilir"><svg class="forecast-chart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Gelir, gider ve tahmini bakiye grafiği"><rect x="${left}" y="${zero}" width="${right-left}" height="${Math.max(0,bottom-zero)}" fill="#fff1f1"/>${ticks.map(v=>`<line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" stroke="#dbe5df"/><text x="${left-5}" y="${y(v)+4}" text-anchor="end" fill="#52675d" font-size="10">${compact(v)}</text>`).join('')}<line x1="${left}" x2="${right}" y1="${zero}" y2="${zero}" stroke="#aab9b2" stroke-dasharray="4 3"/>${groups.map((r,i)=>`<g><title>${dateText(r.end)}: Gelir ${money(r.income)}, gider ${money(r.expense)}, bakiye ${money(r.balance)}</title><rect x="${x(i)-bar-2}" y="${y(r.income)}" width="${bar}" height="${Math.max(0,zero-y(r.income))}" rx="2" fill="#16966b"/><rect x="${x(i)+2}" y="${zero}" width="${bar}" height="${Math.max(0,y(-r.expense)-zero)}" rx="2" fill="#d94b50"/><text x="${x(i)}" y="194" font-size="10" text-anchor="middle" fill="#52675d">${r.end.slice(8)}.${r.end.slice(5,7)}</text><text x="${x(i)}" y="207" font-size="9" text-anchor="middle" fill="#52675d">${r.end.slice(0,4)}</text></g>`).join('')}<polyline points="${path}" stroke="#2464c5" stroke-width="2.8" stroke-linejoin="round" fill="none"/>${groups.map((r,i)=>`<circle cx="${x(i)}" cy="${y(r.balance)}" r="4" fill="${r.balance<0?'#b42328':'#2464c5'}" stroke="white" stroke-width="1.3"><title>${money(r.balance)}</title></circle>`).join('')}</svg></div><p class="field-hint">${stride>1?'Grafikte '+stride+' dönem birleştirildi; ayrıntılar tabloda. ':''}Kırmızı alan sıfırın altındaki nakit açığını gösterir. Grafiği yana kaydırabilirsiniz.</p>`;
}
const projectionLimits={daily:3650,weekly:520,monthly:120,yearly:10};
function refreshProjection(unitChanged=false) {
  const countInput=$('#projection-count'), groupInput=$('#projection-group'), error=$('#projection-error');
  if(!countInput||!groupInput||!error)return;
  const group=groupInput.value, max=projectionLimits[group];
  countInput.max=String(max);
  let count=Number(countInput.value);
  if(unitChanged && Number.isInteger(count) && count>max){count=max;countInput.value=String(count);}
  try {
    Core.horizonDate(today(),count,group);
    projectionCount=count;projectionGroup=group;
    const next=document.createElement('template');
    next.innerHTML=projectionHTML();
    // Keep the actual input elements mounted, so typing never loses keyboard focus.
    const current=$('#tab-content');
    for(const selector of ['.forecast-hero','.forecast-totals','.forecast-min','.forecast-chart-panel','.forecast-periods']){
      const old=current.querySelector(selector), fresh=next.content.querySelector(selector);
      if(!old||!fresh)throw new Error('Projeksiyon hesaplanamadı.');
      old.replaceWith(fresh);
    }
    error.textContent='';
    countInput.removeAttribute('aria-invalid');
    current.classList.remove('forecast-stale');
  }catch(e){
    error.textContent=e.message+' Son geçerli sonuç gösteriliyor.';
    countInput.setAttribute('aria-invalid','true');
    $('#tab-content').classList.add('forecast-stale');
  }
}
function archiveModal(){
  const ids=activeAccount()?descendants(state.activeKasaId,true):new Set(state.kasalar.map(k=>k.id));
  const tx=state.transactions.filter(t=>t.archived&&ids.has(t.kasaId)),plans=(state.plans||[]).filter(p=>p.archived&&ids.has(p.kasaId));
  openModal('Arşiv',`<p class="field-hint">Arşivlenen gerçek işlemler bakiyede kalır. Arşivlenen planlar gelecekteki tahmine dahil edilmez.</p>${[...tx.map(t=>[t,false]),...plans.map(p=>[p,true])].map(([t,isPlan])=>`<div class="projection-plan"><strong>${esc(t.title||t.description||t.customerName||'İşlem')} · ${money(t.amountCents)}</strong><small>${dateText(t.startDate||t.date)}</small><button class="secondary-button" data-action="restore-${isPlan?'plan':'transaction'}" data-id="${esc(t.id)}">Arşivden çıkar</button></div>`).join('')||'<p>Arşiv boş.</p>'}`);
}
function currentForecast(){
  const ids=descendants(state.activeKasaId,true),plans=(state.plans||[]).filter(p=>ids.has(p.kasaId)&&!p.archived);
  return Core.projection(plans,accountTransactions(state.activeKasaId),today(),Core.horizonDate(today(),projectionCount,projectionGroup),projectionGroup,projectionCount);
}
function projectionReportHTML(){
  const f=currentForecast(), ids=descendants(state.activeKasaId,true),plans=(state.plans||[]).filter(p=>ids.has(p.kasaId)&&!p.archived);
  return `<!doctype html><html lang="tr"><meta charset="utf-8"><title>BHU Projeksiyon</title><style>body{font:12px -apple-system,sans-serif;color:#183c2a;padding:16px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px;border-bottom:1px solid #ddd;overflow-wrap:anywhere}svg{width:100%;height:auto;max-height:220px}tr{break-inside:avoid}.forecast-legend{display:flex;gap:12px}h2{font-size:15px}</style><body><h1>BHU · ${esc(activeAccount().name)}</h1><p>${today()} – ${f.rows[f.rows.length-1].end} · Tahmini nakit akışı</p><p>Başlangıç ${money(f.opening)} · Gelir ${money(f.income)} · Gider ${money(f.expense)} · Son bakiye ${money(f.balance)}</p>${forecastChart(f)}<h2>Dönem özeti</h2><table><thead><tr><th>Dönem</th><th>Gelir</th><th>Gider</th><th>Bakiye</th></tr></thead><tbody>${f.rows.map(r=>`<tr><td>${r.end}</td><td>${money(r.income)}</td><td>${money(r.expense)}</td><td>${money(r.balance)}</td></tr>`).join('')}</tbody></table><h2>Planlar</h2><table><thead><tr><th>Plan / cari</th><th>Vade</th><th>Tür</th><th>Tutar</th></tr></thead><tbody>${plans.map(p=>`<tr><td>${esc(p.title)} · ${esc(p.customerName||'')}</td><td>${p.startDate}</td><td>${p.type==='income'?'Gelir':'Gider'} · ${frequencyLabels[p.frequency]}</td><td>${money(p.amountCents)}</td></tr>`).join('')}</tbody></table></body></html>`;
}
function projectionHTML() {
  const ids=descendants(state.activeKasaId,true), plans=(state.plans||[]).filter(p=>ids.has(p.kasaId)&&!p.archived);
  let forecast, projectionEnd;
  try{projectionEnd=Core.horizonDate(today(),projectionCount,projectionGroup);forecast=Core.projection(plans,accountTransactions(state.activeKasaId),today(),projectionEnd,projectionGroup,projectionCount);}catch(error){return `<p class="inline-error">${esc(error.message)}</p><button class="secondary-button" data-action="new-projection-plan" data-type="income">Plan ekle</button>`;}
  const overdue=plans.flatMap(p=>Core.planOccurrences(p,p.startDate,today())).sort((a,b)=>a.date.localeCompare(b.date));
  return `<section class="panel projection-panel forecast-overview">
    <header class="forecast-heading"><div><p class="forecast-kicker">NAKİT AKIŞI</p><h2>Projeksiyon</h2><p class="field-hint">${esc(activeAccount().name)} · Dahil edilen alt hesaplar</p></div></header>
    <form id="projection-form" class="forecast-controls"><div class="forecast-fields"><div class="field"><label for="projection-count">Süre</label><input id="projection-count" type="number" inputmode="numeric" min="1" max="${projectionLimits[projectionGroup]}" step="1" value="${projectionCount}" required></div><div class="field"><label for="projection-group">Zaman birimi</label><select id="projection-group">${Object.entries({daily:'Gün',weekly:'Hafta',monthly:'Ay',yearly:'Yıl'}).map(([k,v])=>`<option value="${k}" ${projectionGroup===k?'selected':''}>${v}</option>`).join('')}</select></div></div><p id="projection-error" class="inline-error" role="status" aria-live="polite" tabindex="-1"></p></form>
    <div class="forecast-hero ${forecast.balance<0?'forecast-negative':''}"><small>${dateText(projectionEnd)} · Tahmini bakiye</small><strong>${money(forecast.balance)}</strong><span>Bugünkü bakiye: ${money(forecast.opening)}</span></div>
    <div class="forecast-totals"><div><small>↗ Beklenen gelir</small><strong class="income-text">${money(forecast.income)}</strong></div><div><small>↘ Beklenen gider</small><strong class="expense-text">${money(forecast.expense)}</strong></div></div>
    <div class="forecast-min ${forecast.minBalance<0?'forecast-risk':''}"><span>${forecast.minBalance<0?'⚠ Nakit açığı riski':'En düşük tahmini bakiye'}</span><strong>${money(forecast.minBalance)}</strong></div>
    <div class="forecast-plan-buttons"><button class="secondary-button" data-action="new-projection-plan" data-type="income">＋ Planlı gelir</button><button class="secondary-button" data-action="new-projection-plan" data-type="expense">＋ Planlı gider</button></div>
    </section>
    <section class="panel projection-panel forecast-chart-panel"><div class="forecast-section-heading"><h2>Nakit akışı grafiği</h2><span>TL</span></div><div class="forecast-plan-buttons no-print"><button class="secondary-button" data-action="print-projection">Yazdır / PDF</button><button class="secondary-button" data-action="share-projection">CSV paylaş / indir</button></div>${forecastChart(forecast)}</section><section class="panel projection-panel forecast-periods"><div class="forecast-section-heading"><h2>Dönem özeti</h2><span>${forecast.rows.length} dönem</span></div>
    <div class="projection-table"><table><thead><tr><th>Dönem sonu</th><th>Gelir</th><th>Gider</th><th>Bakiye</th></tr></thead><tbody>${forecast.rows.map(r=>`<tr><td>${dateText(r.end)}</td><td class="income-text">${money(r.income)}</td><td class="expense-text">${money(r.expense)}</td><td class="${r.balance<0?'expense-text':''}">${money(r.balance)}</td></tr>`).join('')}</tbody></table></div></section>
    <details class="panel projection-panel forecast-details" ${plans.length?'open':''}><summary>Planlı gelir ve giderler <span>${plans.length}</span></summary><div class="forecast-detail-body">${plans.map(p=>`<div class="projection-plan"><div class="forecast-plan-line"><strong>${esc(p.title)}</strong><strong class="${p.type}-text">${money(p.amountCents)}</strong></div><small>${esc(p.customerName||'')} ${esc(p.category)} · ${frequencyLabels[p.frequency]} · ${dateText(p.startDate)}${p.endDate?' – '+dateText(p.endDate):''}</small>${p.description?`<small>${esc(p.description)}</small>`:''}${p.attachments?.length?attachmentsHTML(p.attachments,false):''}<div class="forecast-plan-buttons"><button class="secondary-button" data-action="edit-plan" data-id="${esc(p.id)}">Düzenle</button><button class="secondary-button" data-action="archive-plan" data-id="${esc(p.id)}">Arşivle</button><button class="secondary-button" data-action="delete-plan" data-id="${esc(p.id)}">Sil</button></div></div>`).join('')||'<p class="field-hint">Henüz plan eklenmedi.</p>'}</div></details>
    <details class="panel projection-panel forecast-details" ${overdue.length?'open':''}><summary>Vadesi gelen işlemler <span>${overdue.length}</span></summary><div class="forecast-detail-body"><p class="field-hint">Geçmiş vadeler tahmine eklenmez. Bugünkü vadeler dahildir.</p>${overdue.slice(0,200).map(({date,plan:p})=>`<div class="projection-plan"><div class="forecast-plan-line"><strong>${esc(p.title)}</strong><strong>${money(p.amountCents)}</strong></div><small>${dateText(date)}</small><button class="secondary-button" data-action="settle-plan" data-id="${esc(p.id)}" data-date="${date}">Gerçekleşti olarak kaydet</button></div>`).join('')||'<p class="field-hint">Bekleyen vade yok.</p>'}${overdue.length>200?'<p>İlk 200 vade gösteriliyor.</p>':''}</div></details>`;
}
let importCheckpoint = false;
(async function start() {
  try { await loadInitialState(); }
  finally {
    booting = false; $('#app').removeAttribute('inert'); $('#app-loading')?.remove(); render();
    if (loadError) notice(loadError, true);
    else if (recoveryRaw) notice('Önceki kayıtlarınız açıldı. Özgün kaydı ayarlardan dışa aktarabilirsiniz. İlk değişiklikte yeni biçim kaydedilir.', true);
  }
})();
