// ==UserScript==
// @name         Datart.cz – Exporter produktů a parametrů
// @namespace    https://github.com/PalermoCz/E-shops-Export
// @version      1.1
// @updateURL    https://raw.githubusercontent.com/PalermoCz/E-shops-Export/main/datart-exporter.user.js
// @downloadURL  https://raw.githubusercontent.com/PalermoCz/E-shops-Export/main/datart-exporter.user.js
// @description  Dokliká všechny položky ("Načíst další"), vyexportuje VIP ceny nebo parametry filtrů do CSV a aplikuje filtry z odkazu od AI.
// @match        https://www.datart.cz/*
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  let isRunning = false;
  let abortRequested = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const cleanText = (el) =>
    el ? el.textContent.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim() : '';

  const cleanTextNoSr = (el) => {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.sr-only, ufo-tooltip').forEach((n) => n.remove());
    return cleanText(clone);
  };

  const parsePrice = (str) => {
    if (!str) return '';
    const digits = String(str).replace(/[^\d]/g, '');
    return digits ? Number(digits) : '';
  };

  const isVisible = (el) =>
    !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

  function getCards() {
    return [...document.querySelectorAll('div.product-box')];
  }

  function getTotalAvailableCount() {
    const el = document.querySelector('.filter-parameters-box-info .count strong');
    if (!el) return null;
    const digits = cleanText(el).replace(/[^\d]/g, '');
    return digits ? Number(digits) : null;
  }

  function getLoadMoreButton() {
    const btn = document.querySelector('a.js-pagination-show-next, .pagination-panel__show-more-button');
    if (!btn || !isVisible(btn)) return null;
    if (
      btn.classList.contains('loading') ||
      btn.classList.contains('ufo-button--loading') ||
      btn.classList.contains('disabled') ||
      btn.getAttribute('aria-disabled') === 'true'
    ) {
      return 'loading';
    }
    return btn;
  }

  function waitForNewCards(previousCount, timeoutMs = 12000) {
    return new Promise((resolve) => {
      const container = getCards()[0]?.parentElement?.parentElement || document.body;
      let settled = false;

      const finish = (added) => {
        if (settled) return;
        settled = true;
        observer.disconnect();
        clearInterval(poll);
        clearTimeout(timer);
        resolve(added);
      };

      const check = () => {
        const currentCount = getCards().length;
        if (currentCount > previousCount) {
          finish(true);
          return;
        }
        const nextBtn = document.querySelector('a.js-pagination-show-next, .pagination-panel__show-more-button');
        if (!nextBtn || !isVisible(nextBtn)) {
          finish(currentCount > previousCount);
        }
      };

      const observer = new MutationObserver(check);
      observer.observe(container, { childList: true, subtree: true });

      const poll = setInterval(check, 250);
      const timer = setTimeout(() => finish(getCards().length > previousCount), timeoutMs);
    });
  }

  function extractProducts(ignoreUsed) {
    const seenKeys = new Set();
    const items = [];

    for (const card of getCards()) {
      let gtm = {};
      try {
        if (card.dataset.gtmDataProduct) {
          gtm = JSON.parse(card.dataset.gtmDataProduct);
        }
      } catch (_) {}

      const titleLink = card.querySelector('.item-title a');
      const href = titleLink ? new URL(titleLink.getAttribute('href'), location.origin).href : '';
      const code = card.dataset.productMatch || gtm.item_id || '';

      const cartBtn = card.querySelector('[data-target*="id="], button[id^="btn-"]');
      let id = '';
      if (cartBtn) {
        const target = cartBtn.getAttribute('data-target') || cartBtn.id || '';
        const m = target.match(/(?:id=|btn-)(\d+)/);
        if (m) id = m[1];
      }

      const uniqueKey = id || code || href;
      if (!uniqueKey || seenKeys.has(uniqueKey)) continue;
      seenKeys.add(uniqueKey);

      const flags = [...card.querySelectorAll('.product-flags .flag')]
        .map((f) => cleanText(f))
        .filter(Boolean);
      const flagsStr = flags.length ? flags.join(', ') : (gtm.item_labels || '');

      const name = cleanText(titleLink) || gtm.item_name || '';
      const brand = card.dataset.brand || gtm.item_brand || '';

      const isUsed =
        /bazar|rozbaleno|zánovní|kosmetickou vadou|mírným poškozením/i.test(flagsStr) ||
        /bazar|rozbaleno|zánovní/i.test(name);

      if (ignoreUsed && isUsed) continue;

      const priceWrap = card.querySelector('.item-price');
      const actualPrice =
        parsePrice(cleanTextNoSr(card.querySelector('.price-box .actual'))) ||
        parsePrice(priceWrap?.dataset.productPrice) ||
        (typeof gtm.price === 'number' ? gtm.price : '');

      const strikePrice = parsePrice(cleanTextNoSr(card.querySelector('.price-box .cut-price--strike')));
      const origPrice = strikePrice || actualPrice;
      const discountPct =
        origPrice && actualPrice && origPrice > actualPrice
          ? Math.round(((origPrice - actualPrice) / origPrice) * 100)
          : 0;

      const bazarVariantPrice = parsePrice(cleanText(card.querySelector('.variant-bazar strong')));
      const eshopStock = cleanTextNoSr(card.querySelector('.product-availability-state')) || gtm.item_availability_state || '';
      const delivery = cleanText(card.querySelector('.product-availability-estimated-delivery'));
      const storeStock = cleanText(card.querySelector('.reservation-to-pickup'));
      const rating = cleanText(card.querySelector('.rating-wrap .bold')) || (gtm.item_rating || '');
      const reviews = cleanText(card.querySelector('.rating-wrap .text-underline'));
      const description = cleanText(card.querySelector('.item-description'));

      items.push({
        id,
        code,
        brand,
        name,
        condition: isUsed ? 'Bazar / Rozbaleno' : 'Nové',
        actualPrice,
        origPrice,
        discountPct,
        flagsStr,
        bazarVariantPrice,
        eshopStock,
        delivery,
        storeStock,
        rating,
        reviews,
        description,
        url: href
      });
    }

    return items;
  }

  function downloadCsv(headers, rows, prefix) {
    const escCsv = (val) => `"${String(val ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
    const lines = [
      headers.join(';'),
      ...rows.map((row) => row.map(escCsv).join(';'))
    ];

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
    a.href = url;
    a.download = `${prefix}_${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportProductsCsv(items) {
    const headers = [
      'ID',
      'Kod',
      'Znacka',
      'Nazev',
      'Stav',
      'Cena_Kc',
      'Puvodni_cena_Kc',
      'Uspora_pct',
      'Stitky',
      'Bazar_od_Kc',
      'Dostupnost_eshop',
      'Dodani',
      'Dostupnost_prodejny',
      'Hodnoceni',
      'Pocet_recenzi',
      'Popis',
      'URL'
    ];

    const rows = items.map((p) => [
      p.id,
      p.code,
      p.brand,
      p.name,
      p.condition,
      p.actualPrice,
      p.origPrice,
      p.discountPct,
      p.flagsStr,
      p.bazarVariantPrice,
      p.eshopStock,
      p.delivery,
      p.storeStock,
      p.rating,
      p.reviews,
      p.description,
      p.url
    ]);

    downloadCsv(headers, rows, 'datart_produkty');
  }

  function extractAndExportParameters(statusEl) {
    const form = document.querySelector('#parametric-filter-form');
    if (!form) {
      statusEl.style.color = '#f87171';
      statusEl.textContent = 'Formulář filtrů nenalezen.';
      return;
    }

    const baseUrl = `${location.origin}${location.pathname}`;
    const rows = [];

    for (const fieldset of form.querySelectorAll('fieldset')) {
      const legendEl = fieldset.querySelector('legend');
      const groupName = cleanText(legendEl) || 'Parametr';

      const regionMap = new Map();
      const selectEl = fieldset.querySelector('select.select-group');
      if (selectEl) {
        for (const opt of selectEl.querySelectorAll('option')) {
          if (opt.value && opt.value !== '0') {
            regionMap.set(opt.value, cleanText(opt));
          }
        }
      }

      for (const label of fieldset.querySelectorAll('label')) {
        const input = label.querySelector('input[type="checkbox"]');
        if (!input) continue;

        const nameAttr = input.getAttribute('name') || '';
        const valAttr = input.value || '';
        const optName =
          cleanText(label.querySelector('.filter-item-name')) ||
          label.dataset.value ||
          '';
        const countDigits = cleanText(label.querySelector('.filter-item-count')).replace(/[^\d]/g, '');
        const count = countDigits ? Number(countDigits) : '';

        const regionIdx = label.dataset.groupIndex;
        const effectiveGroup =
          regionIdx && regionMap.has(regionIdx)
            ? `${groupName} (${regionMap.get(regionIdx)})`
            : groupName;

        const state = input.checked
          ? 'Vybráno'
          : input.disabled || count === 0
          ? 'Nedostupné (0 ks)'
          : 'Dostupné';

        rows.push([
          effectiveGroup,
          'Výběr',
          optName,
          count,
          state,
          nameAttr && valAttr ? `${nameAttr}=${valAttr}` : '',
          baseUrl
        ]);
      }

      const minInput = fieldset.querySelector('input[name$="[min]"], input[data-name$="[min]"]');
      const maxInput = fieldset.querySelector('input[name$="[max]"], input[data-name$="[max]"]');
      if (minInput && maxInput) {
        const minName = minInput.getAttribute('name') || minInput.dataset.name || '';
        const maxName = maxInput.getAttribute('name') || maxInput.dataset.name || '';
        const minVal = minInput.dataset.rangeMin || minInput.placeholder || 'Od';
        const maxVal = maxInput.dataset.rangeMax || maxInput.placeholder || 'Do';
        const unit = minInput.dataset.unit || '';

        rows.push([
          groupName,
          'Rozsah',
          `${minVal} ${unit} – ${maxVal} ${unit}`.trim(),
          '',
          'Rozsah',
          minName && maxName ? `${minName}=MIN&${maxName}=MAX` : '',
          baseUrl
        ]);
      }
    }

    const headers = [
      'Parametr',
      'Typ',
      'Hodnota',
      'Pocet_polozek',
      'Stav',
      'Filtr_klic',
      'Zakladni_URL_kategorie'
    ];

    downloadCsv(headers, rows, 'datart_parametry');
    statusEl.style.color = '#4ade80';
    statusEl.textContent = `Parametry: ${rows.length} voleb → CSV staženo`;
  }

  async function applyAiFilterFromHash() {
    const hash = location.hash || '';
    if (!hash.includes('ai_filter=')) return;

    const raw = decodeURIComponent(hash.split('ai_filter=')[1] || '');
    if (!raw) return;

    history.replaceState(null, '', location.pathname + location.search);

    const pairs = raw.split('&').map((p) => {
      const idx = p.indexOf('=');
      return idx > -1 ? [p.slice(0, idx), p.slice(idx + 1)] : [p, ''];
    });

    let orderValue = null;
    const form = document.querySelector('#parametric-filter-form');
    let changed = false;

    for (const [k, v] of pairs) {
      if (k === 'order') {
        orderValue = v;
        continue;
      }
      if (!form) continue;

      const checkbox = [...form.querySelectorAll('input[type="checkbox"]')].find(
        (inp) => inp.name === k && inp.value === v
      );
      if (checkbox && !checkbox.checked) {
        checkbox.checked = true;
        checkbox.dispatchEvent(new Event('change', { bubbles: true }));
        changed = true;
        continue;
      }

      const numInput = [...form.querySelectorAll('input[type="number"]')].find(
        (inp) => inp.name === k || inp.dataset.name === k
      );
      if (numInput && v && v !== 'MIN' && v !== 'MAX') {
        numInput.value = v;
        numInput.dispatchEvent(new Event('input', { bubbles: true }));
        numInput.dispatchEvent(new Event('change', { bubbles: true }));
        changed = true;
      }
    }

    if (changed) {
      await sleep(700);
      const confirmBtn = form?.querySelector('.RangePickerGroup__custom-range-button:not([disabled])');
      if (confirmBtn) confirmBtn.click();
    }

    if (orderValue) {
      await sleep(900);
      const sortLink = document.querySelector(`a[data-value="${orderValue}"][data-ufo-sorting-name]`);
      if (sortLink && !sortLink.classList.contains('active')) {
        sortLink.click();
      }
    }
  }

  function createPanel() {
    if (document.getElementById('datart-ai-exporter')) return;

    const panel = document.createElement('div');
    panel.id = 'datart-ai-exporter';
    Object.assign(panel.style, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '999999',
      background: '#18181b',
      color: '#f4f4f5',
      border: '1px solid #3f3f46',
      borderRadius: '10px',
      padding: '10px 12px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '12px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
      display: 'none',
      flexDirection: 'column',
      gap: '8px',
      minWidth: '245px'
    });

    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;font-weight:600;">
        <span>Datart Exporter v1.1</span>
        <span id="datart-exp-count" style="color:#a1a1aa;font-weight:400;">0 ks</span>
      </div>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;color:#d4d4d8;user-select:none;">
        <input type="checkbox" id="datart-chk-no-used" checked style="accent-color:#e11d48;cursor:pointer;">
        <span>Ignorovat bazarové / rozbalené</span>
      </label>
      <div id="datart-exp-status" style="color:#a1a1aa;font-size:11px;">Připraveno</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button id="datart-btn-all" style="flex:1;background:#e11d48;color:#fff;border:none;border-radius:6px;padding:6px 8px;cursor:pointer;font-weight:600;">Načíst vše &amp; CSV</button>
        <button id="datart-btn-now" style="background:#27272a;color:#e4e4e7;border:1px solid #3f3f46;border-radius:6px;padding:6px 8px;cursor:pointer;">Jen načtené</button>
        <button id="datart-btn-stop" style="display:none;background:#dc2626;color:#fff;border:none;border-radius:6px;padding:6px 8px;cursor:pointer;font-weight:600;">Stop</button>
      </div>
      <button id="datart-btn-params" style="width:100%;background:#27272a;color:#fda4af;border:1px solid #3f3f46;border-radius:6px;padding:5px 8px;cursor:pointer;font-weight:500;">Export parametrů (CSV)</button>
    `;

    document.body.appendChild(panel);

    const statusEl = panel.querySelector('#datart-exp-status');
    const countEl = panel.querySelector('#datart-exp-count');
    const chkNoUsed = panel.querySelector('#datart-chk-no-used');
    const btnAll = panel.querySelector('#datart-btn-all');
    const btnNow = panel.querySelector('#datart-btn-now');
    const btnStop = panel.querySelector('#datart-btn-stop');
    const btnParams = panel.querySelector('#datart-btn-params');

    const updateVisibilityAndCount = () => {
      const cards = getCards();
      const hasForm = !!document.querySelector('#parametric-filter-form');

      if (cards.length === 0 && !hasForm) {
        panel.style.display = 'none';
      } else {
        panel.style.display = 'flex';
        const total = getTotalAvailableCount();
        const hasMore = !!getLoadMoreButton();
        if (total) {
          countEl.textContent = `${cards.length} / ${total} ks`;
        } else {
          countEl.textContent = `${cards.length} ks${hasMore ? ' (+ další)' : ''}`;
        }
      }
    };

    setInterval(updateVisibilityAndCount, 1000);
    updateVisibilityAndCount();

    const finishProductExport = (labelPrefix) => {
      const items = extractProducts(chkNoUsed.checked);
      exportProductsCsv(items);
      statusEl.style.color = '#4ade80';
      statusEl.textContent = `${labelPrefix}: ${items.length} položek → CSV staženo`;
    };

    btnNow.addEventListener('click', () => {
      if (isRunning) return;
      finishProductExport('Exportováno');
    });

    btnStop.addEventListener('click', () => {
      abortRequested = true;
      statusEl.textContent = 'Zastavuji po aktuální dávce…';
    });

    btnParams.addEventListener('click', () => {
      if (isRunning) return;
      extractAndExportParameters(statusEl);
    });

    btnAll.addEventListener('click', async () => {
      if (isRunning) return;
      isRunning = true;
      abortRequested = false;
      btnAll.disabled = true;
      btnNow.disabled = true;
      btnParams.disabled = true;
      btnStop.style.display = 'inline-block';
      statusEl.style.color = '#fbbf24';

      let clicks = 0;

      while (!abortRequested) {
        const btn = getLoadMoreButton();
        if (!btn) break;

        if (btn === 'loading') {
          await sleep(300);
          continue;
        }

        const beforeCount = getCards().length;
        const total = getTotalAvailableCount();
        clicks++;
        statusEl.textContent = total
          ? `Klik ${clicks}… (${beforeCount} / ${total} ks)`
          : `Klik ${clicks}… (načteno ${beforeCount} ks)`;

        btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
        await sleep(250);
        btn.click();

        const added = await waitForNewCards(beforeCount, 12000);
        if (!added) break;

        await sleep(550);
        updateVisibilityAndCount();
      }

      isRunning = false;
      btnAll.disabled = false;
      btnNow.disabled = false;
      btnParams.disabled = false;
      btnStop.style.display = 'none';

      finishProductExport(abortRequested ? 'Zastaveno' : 'Hotovo');
    });

    applyAiFilterFromHash();
    window.addEventListener('hashchange', applyAiFilterFromHash);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createPanel);
  } else {
    createPanel();
  }
})();
