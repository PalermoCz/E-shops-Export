// ==UserScript==
// @name         Planeo.cz – Exporter produktů a parametrů
// @namespace    https://github.com/PalermoCz/E-shops-Export
// @version      1.1
// @updateURL    https://raw.githubusercontent.com/PalermoCz/E-shops-Export/main/planeo-exporter.user.js
// @downloadURL  https://raw.githubusercontent.com/PalermoCz/E-shops-Export/main/planeo-exporter.user.js
// @description  Dokliká všechny položky ("Zobrazit dalších 24"), vyexportuje přihlášené ceny nebo parametry filtrů do CSV a aplikuje filtry z odkazu od AI.
// @match        https://www.planeo.cz/*
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  let isRunning = false;
  let abortRequested = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const cleanText = (el) =>
    el ? el.textContent.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim() : '';

  const parsePrice = (str) => {
    if (!str) return '';
    const digits = String(str).replace(/[^\d]/g, '');
    return digits ? Number(digits) : '';
  };

  const isVisible = (el) =>
    !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

  function getCards() {
    return [...document.querySelectorAll('div.fd-product-card[data-testid="catalogue.item"]')];
  }

  function getLoadMoreButton() {
    const candidates = [
      ...document.querySelectorAll('a.fd-button[href*="offset="], button[data-testid*="load-more"], a[data-testid*="next"]')
    ];
    const btn = candidates.find(
      (el) => isVisible(el) && /zobrazit\s+dalších|načíst\s+další/i.test(cleanText(el))
    );
    if (!btn) return null;
    if (
      btn.classList.contains('loading') ||
      btn.classList.contains('is-loading') ||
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
        if (!getLoadMoreButton()) {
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
      const id = card.dataset.gtmProductId || '';
      const compareEl = card.querySelector('[data-id^="compare-button-"]');
      const code = compareEl
        ? compareEl.dataset.id.replace('compare-button-', '')
        : id;

      const titleLink = card.querySelector('a[data-testid="catalogue.item.title"]');
      const href = titleLink ? new URL(titleLink.getAttribute('href'), location.origin).href : '';

      const uniqueKey = id || code || href;
      if (!uniqueKey || seenKeys.has(uniqueKey)) continue;
      seenKeys.add(uniqueKey);

      const name = cleanText(titleLink) || card.dataset.gtmProductName || '';
      const brand = card.dataset.gtmProductBrand || '';

      const stickers = [...card.querySelectorAll('[data-testid="catalogue.item.stickers"] *')]
        .filter((el) => el.children.length === 0 && cleanText(el))
        .map((el) => cleanText(el));
      const flagsStr = [...new Set(stickers)].join(', ');

      const isUsed =
        /rozbalen|zánovn|použit|vystaven|poškozen/i.test(flagsStr) ||
        /rozbalen|zánovn|použit|vystaven/i.test(name);

      if (ignoreUsed && isUsed) continue;

      const priceEl = card.querySelector('[data-testid="catalogue.item.price"]');
      const finalPrice =
        parsePrice(priceEl?.dataset.testValue) ||
        parsePrice(cleanText(priceEl));

      const beforePriceEl = card.querySelector('[data-testid="catalogue.item.before-price"]');
      const strikePrice = parsePrice(cleanText(beforePriceEl));
      const origPrice = strikePrice || finalPrice;

      const discountPct =
        origPrice && finalPrice && origPrice > finalPrice
          ? Math.round(((origPrice - finalPrice) / origPrice) * 100)
          : 0;

      const eshopStock = cleanText(card.querySelector('[data-testid="catalogue.item.availability.delivery.text"]'));
      const delivery = cleanText(card.querySelector('[data-testid="catalogue.item.availability.delivery.info"]'));
      const storeText = cleanText(card.querySelector('[data-testid="catalogue.item.availability.store.text"]'));
      const storeInfo = cleanText(card.querySelector('[data-testid="catalogue.item.availability.store.info"]'));
      const storeStock = [storeText, storeInfo].filter(Boolean).join(' ');

      const rating = cleanText(card.querySelector('[data-testid="catalogue.item.rating.value-rating"]'));
      const reviewsRaw = cleanText(card.querySelector('[data-testid="catalogue.item.rating"] .fd-text--muted'));
      const reviews = reviewsRaw.replace(/[^\d]/g, '');
      const description = cleanText(card.querySelector('[data-testid="catalogue.item.description"]'));

      items.push({
        id,
        code,
        brand,
        name,
        condition: isUsed ? 'Rozbaleno / Zánovní' : 'Nové',
        finalPrice,
        origPrice,
        discountPct,
        flagsStr,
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
      p.finalPrice,
      p.origPrice,
      p.discountPct,
      p.flagsStr,
      p.eshopStock,
      p.delivery,
      p.storeStock,
      p.rating,
      p.reviews,
      p.description,
      p.url
    ]);

    downloadCsv(headers, rows, 'planeo_produkty');
  }

  async function expandAllFilterOptions(sidebar) {
    if (!sidebar) return;
    for (let round = 0; round < 15; round++) {
      const moreBtns = [...sidebar.querySelectorAll('button.js-product-filter-load-more-options')].filter(isVisible);
      if (moreBtns.length === 0) break;
      for (const btn of moreBtns) {
        btn.click();
        await sleep(300);
      }
    }
  }

  async function extractAndExportParameters(statusEl) {
    const sidebar = document.querySelector('#product-filter-sidebar');
    if (!sidebar) {
      statusEl.style.color = '#f87171';
      statusEl.textContent = 'Panel filtrů nenalezen.';
      return;
    }

    statusEl.style.color = '#fbbf24';
    statusEl.textContent = 'Rozbaluji všechny volby filtrů…';
    await expandAllFilterOptions(sidebar);

    const baseUrl = `${location.origin}${location.pathname}`;
    const rows = [];

    for (const block of sidebar.querySelectorAll('.fd-toggle')) {
      const triggerEl = block.querySelector('.fd-toggle__trigger');
      let groupName = 'Parametr';
      if (triggerEl) {
        const clone = triggerEl.cloneNode(true);
        clone.querySelectorAll('.fd-toggle__trigger-icon').forEach((n) => n.remove());
        groupName = cleanText(clone) || 'Parametr';
      }

      const regionMap = new Map();
      const regionSelect = block.querySelector('select.js-product-filter-store-availability-select');
      if (regionSelect) {
        for (const opt of regionSelect.querySelectorAll('option')) {
          if (opt.value) {
            regionMap.set(opt.value, cleanText(opt));
          }
        }
      }

      for (const box of block.querySelectorAll('.fd-checkbox')) {
        const input = box.querySelector('input[type="checkbox"]');
        if (!input) continue;

        const nameAttr = input.getAttribute('name') || '';
        const valAttr = input.value || '';

        const labelEl = box.querySelector('label');
        let optName = '';
        let count = '';
        if (labelEl) {
          const countEl = labelEl.querySelector('.fd-label');
          if (countEl) {
            const digits = cleanText(countEl).replace(/[^\d]/g, '');
            count = digits ? Number(digits) : '';
          }
          const clone = labelEl.cloneNode(true);
          clone.querySelectorAll('.fd-label').forEach((n) => n.remove());
          optName = cleanText(clone);
        }

        const regionWrapper = box.closest('[data-select-toggle-group]');
        const regionCode = regionWrapper?.dataset.selectToggleGroup;
        const effectiveGroup =
          regionCode && regionMap.has(regionCode)
            ? `${groupName} (${regionMap.get(regionCode)})`
            : groupName;

        const checked = input.checked || input.dataset.checked === 'true';
        const state = checked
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

      const slider = block.querySelector('.fd-range__slider[data-range-name]');
      if (slider) {
        const rangeName = slider.dataset.rangeName || 'price';
        const minVal = slider.dataset.rangeMin || '';
        const maxVal = slider.dataset.rangeMax || '';
        rows.push([
          groupName,
          'Rozsah',
          `${minVal} Kč – ${maxVal} Kč`,
          '',
          'Rozsah',
          `${rangeName}_min=MIN&${rangeName}_max=MAX`,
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

    downloadCsv(headers, rows, 'planeo_parametry');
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

    for (const [k, v] of pairs) {
      if (k === 'sorting') {
        const sortLink = document.querySelector(`a.js-product-filter-sorting[data-product-filter-sorting="${v}"]`);
        if (sortLink && sortLink.getAttribute('aria-current') !== 'true') {
          sortLink.click();
          await sleep(1200);
        }
        continue;
      }

      if (k === 'price_min' && v !== 'MIN') {
        const minInp = document.querySelector('#price-start');
        if (minInp) {
          minInp.value = v;
          minInp.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(1000);
        }
        continue;
      }

      if (k === 'price_max' && v !== 'MAX') {
        const maxInp = document.querySelector('#price-end');
        if (maxInp) {
          maxInp.value = v;
          maxInp.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(1000);
        }
        continue;
      }

      // Rozbalení sbalené sekce a skrytých voleb po každém AJAX překreslení
      let checkbox = [...document.querySelectorAll('#product-filter-sidebar input[type="checkbox"]')].find(
        (inp) => inp.name === k && inp.value === v
      );

      if (!checkbox) {
        await expandAllFilterOptions(document.querySelector('#product-filter-sidebar'));
        checkbox = [...document.querySelectorAll('#product-filter-sidebar input[type="checkbox"]')].find(
          (inp) => inp.name === k && inp.value === v
        );
      }

      if (checkbox && !checkbox.checked && checkbox.dataset.checked !== 'true') {
        const toggleBlock = checkbox.closest('.fd-toggle');
        const trigger = toggleBlock?.querySelector('.fd-toggle__trigger[aria-expanded="false"]');
        if (trigger) {
          trigger.click();
          await sleep(250);
        }

        const moreBtn = toggleBlock?.querySelector('button.js-product-filter-load-more-options');
        if (moreBtn && isVisible(moreBtn)) {
          moreBtn.click();
          await sleep(350);
        }

        const freshCheckbox = [...document.querySelectorAll('#product-filter-sidebar input[type="checkbox"]')].find(
          (inp) => inp.name === k && inp.value === v
        );
        if (freshCheckbox && !freshCheckbox.checked && freshCheckbox.dataset.checked !== 'true') {
          const label = document.querySelector(`label[for="${freshCheckbox.id}"]`);
          if (label) {
            label.click();
          } else {
            freshCheckbox.click();
          }
          await sleep(1200);
        }
      }
    }
  }

  function createPanel() {
    if (document.getElementById('planeo-ai-exporter')) return;

    const panel = document.createElement('div');
    panel.id = 'planeo-ai-exporter';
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
        <span>Planeo Exporter v1.1</span>
        <span id="planeo-exp-count" style="color:#a1a1aa;font-weight:400;">0 ks</span>
      </div>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;color:#d4d4d8;user-select:none;">
        <input type="checkbox" id="planeo-chk-no-used" checked style="accent-color:#16a34a;cursor:pointer;">
        <span>Ignorovat rozbalené / zánovní</span>
      </label>
      <div id="planeo-exp-status" style="color:#a1a1aa;font-size:11px;">Připraveno</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button id="planeo-btn-all" style="flex:1;background:#16a34a;color:#fff;border:none;border-radius:6px;padding:6px 8px;cursor:pointer;font-weight:600;">Načíst vše &amp; CSV</button>
        <button id="planeo-btn-now" style="background:#27272a;color:#e4e4e7;border:1px solid #3f3f46;border-radius:6px;padding:6px 8px;cursor:pointer;">Jen načtené</button>
        <button id="planeo-btn-stop" style="display:none;background:#dc2626;color:#fff;border:none;border-radius:6px;padding:6px 8px;cursor:pointer;font-weight:600;">Stop</button>
      </div>
      <button id="planeo-btn-params" style="width:100%;background:#27272a;color:#86efac;border:1px solid #3f3f46;border-radius:6px;padding:5px 8px;cursor:pointer;font-weight:500;">Export parametrů (CSV)</button>
    `;

    document.body.appendChild(panel);

    const statusEl = panel.querySelector('#planeo-exp-status');
    const countEl = panel.querySelector('#planeo-exp-count');
    const chkNoUsed = panel.querySelector('#planeo-chk-no-used');
    const btnAll = panel.querySelector('#planeo-btn-all');
    const btnNow = panel.querySelector('#planeo-btn-now');
    const btnStop = panel.querySelector('#planeo-btn-stop');
    const btnParams = panel.querySelector('#planeo-btn-params');

    const updateVisibilityAndCount = () => {
      const cards = getCards();
      const hasSidebar = !!document.querySelector('#product-filter-sidebar');

      if (cards.length === 0 && !hasSidebar) {
        panel.style.display = 'none';
      } else {
        panel.style.display = 'flex';
        const hasMore = !!getLoadMoreButton();
        countEl.textContent = `${cards.length} ks${hasMore ? ' (+ další)' : ' (vše)'}`;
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

    btnParams.addEventListener('click', async () => {
      if (isRunning) return;
      isRunning = true;
      btnParams.disabled = true;
      btnAll.disabled = true;
      try {
        await extractAndExportParameters(statusEl);
      } finally {
        isRunning = false;
        btnParams.disabled = false;
        btnAll.disabled = false;
      }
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
        clicks++;
        statusEl.textContent = `Klik ${clicks}… (načteno ${beforeCount} ks)`;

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
