// ==UserScript==
// @name         Alza.cz – Exporter produktů a parametrů
// @namespace    https://github.com/PalermoCz/E-shops-Export
// @version      2.1
// @updateURL    https://raw.githubusercontent.com/PalermoCz/E-shops-Export/main/alza-exporter.user.js
// @downloadURL  https://raw.githubusercontent.com/PalermoCz/E-shops-Export/main/alza-exporter.user.js
// @description  Dokliká všechny položky ("24 dalších..."), vyexportuje produkty nebo všechny parametry filtrů do CSV.
// @match        https://www.alza.cz/*
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  let isRunning = false;
  let abortRequested = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const cleanText = (el) => {
    if (!el) return '';
    return el.innerText
      ? el.innerText.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
      : el.textContent.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  };

  const parsePrice = (str) => {
    if (!str) return '';
    const digits = str.replace(/[^\d]/g, '');
    return digits ? Number(digits) : '';
  };

  const isVisible = (el) =>
    !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

  function getCards() {
    return [...document.querySelectorAll('div.box.browsingitem.js-box')];
  }

  function getTotalAvailableCount() {
    const direct = document.querySelector('#lblNumberItem, .numberItem');
    if (direct) {
      const m = cleanText(direct).match(/(\d[\d\s]*)/);
      if (m) return Number(m[1].replace(/\s/g, ''));
    }
    const candidates = [...document.querySelectorAll('span, div, p')];
    for (const el of candidates) {
      if (el.children.length > 1) continue;
      const txt = cleanText(el);
      const m = txt.match(/^(\d[\d\s]*)\s+polož(ek|ky|ka)$/i);
      if (m) return Number(m[1].replace(/\s/g, ''));
    }
    return null;
  }

  function getLoadMoreButton() {
    const btn = document.querySelector('a.js-button-more');
    if (!btn || !isVisible(btn)) return null;
    if (btn.classList.contains('loading') || btn.getAttribute('aria-disabled') === 'true') {
      return 'loading';
    }
    return btn;
  }

  function waitForNewCards(previousCount, timeoutMs = 10000) {
    return new Promise((resolve) => {
      const container = getCards()[0]?.parentElement || document.body;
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
        if (getCards().length > previousCount) finish(true);
      };

      const observer = new MutationObserver(check);
      observer.observe(container, { childList: true, subtree: true });

      const poll = setInterval(check, 250);
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  function extractProducts(ignoreUsed) {
    const seenIds = new Set();
    const items = [];

    for (const card of getCards()) {
      const id = card.dataset.id || '';
      const linkEl = card.querySelector('a.name.browsinglink, a.js-box-link[href*="-d"]');
      const href = linkEl ? new URL(linkEl.getAttribute('href'), location.origin).href : '';
      const uniqueKey = id || href;

      if (!uniqueKey || seenIds.has(uniqueKey)) continue;
      seenIds.add(uniqueKey);

      const promoLabel = cleanText(card.querySelector('.ads-pb__header'));
      const availability = cleanText(card.querySelector('.avlVal'));

      const isUsed =
        card.dataset.almostnew === 'true' ||
        /rozbaleno|zánovní|použité/i.test(availability) ||
        /z nového/i.test(promoLabel);

      if (ignoreUsed && isUsed) continue;

      const name = cleanText(card.querySelector('a.name.browsinglink')) || cleanText(linkEl);
      const code = card.dataset.code || cleanText(card.querySelector('.codec .code'));
      const variants = cleanText(card.querySelector('.group-variants-wrapper'));
      const primaryPrice = parsePrice(cleanText(card.querySelector('.js-price-box__primary-price__value')));
      const origPriceRaw = parsePrice(cleanText(card.querySelector('.js-compare-price')));
      const couponCode = cleanText(card.querySelector('.coupon-block__label--code'));
      const couponPrice = parsePrice(cleanText(card.querySelector('.coupon-block__price')));
      const rating = cleanText(card.querySelector('.star-rating-block__value'));
      const reviews = cleanText(card.querySelector('.star-rating-block__count')).replace('×', '');
      const description = cleanText(card.querySelector('.Description'));

      const finalPrice = couponPrice !== '' ? couponPrice : primaryPrice;
      const origPrice = origPriceRaw || primaryPrice;
      const discountPct =
        origPrice && finalPrice && origPrice > finalPrice
          ? Math.round(((origPrice - finalPrice) / origPrice) * 100)
          : 0;

      items.push({
        id,
        code,
        name,
        variants,
        condition: isUsed ? 'Rozbaleno / Zánovní' : 'Nové',
        finalPrice,
        origPrice,
        discountPct,
        couponCode,
        promoLabel,
        availability,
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
      'Nazev',
      'Varianty',
      'Stav',
      'Cena_Kc',
      'Puvodni_cena_Kc',
      'Uspora_pct',
      'Kupon_kod',
      'Stitek_akce',
      'Dostupnost',
      'Hodnoceni',
      'Pocet_recenzi',
      'Popis',
      'URL'
    ];

    const rows = items.map((p) => [
      p.id,
      p.code,
      p.name,
      p.variants,
      p.condition,
      p.finalPrice,
      p.origPrice,
      p.discountPct,
      p.couponCode,
      p.promoLabel,
      p.availability,
      p.rating,
      p.reviews,
      p.description,
      p.url
    ]);

    downloadCsv(headers, rows, 'alza_produkty');
  }

  async function extractAndExportParameters(statusEl) {
    let dialog = document.querySelector('#alzaDialog.parametrizationDialog');
    let openedByUs = false;

    if (!dialog || !isVisible(dialog)) {
      const openBtn = [...document.querySelectorAll('a, button')].find(
        (el) => isVisible(el) && cleanText(el) === 'Všechny parametry'
      );
      if (!openBtn) {
        statusEl.style.color = '#f87171';
        statusEl.textContent = 'Tlačítko "Všechny parametry" nenalezeno.';
        return;
      }
      statusEl.style.color = '#fbbf24';
      statusEl.textContent = 'Otevírám Všechny parametry…';
      openBtn.click();
      openedByUs = true;

      for (let i = 0; i < 40; i++) {
        await sleep(100);
        dialog = document.querySelector('#alzaDialog.parametrizationDialog');
        if (dialog && isVisible(dialog) && dialog.querySelector('.parametrizationMenuItem')) {
          break;
        }
      }
    }

    if (!dialog || !isVisible(dialog)) {
      statusEl.style.color = '#f87171';
      statusEl.textContent = 'Nepodařilo se otevřít okno parametrů.';
      return;
    }

    const baseUrl = `${location.origin}${location.pathname}`;
    const menuItems = [...dialog.querySelectorAll('#parametrizationNavigationContainer .parametrizationMenuItem')];
    const paramRows = [];

    for (const tab of menuItems) {
      const tabName = cleanText(tab);
      const tabId = tab.id.replace('parametrizationMenuItem-', '');
      tab.click();
      await sleep(80);

      const groupEl =
        dialog.querySelector(`#parameterGroupData-${tabId}`) ||
        [...dialog.querySelectorAll('.parameterGroupData')].find((g) => isVisible(g));
      if (!groupEl) continue;

      const producerList = groupEl.querySelector('#producerList');
      if (producerList) {
        let subSection = '';
        for (const child of producerList.children) {
          if (child.tagName === 'H4') {
            subSection = cleanText(child);
          } else if (child.classList.contains('cc')) {
            for (const item of child.querySelectorAll('span.chb')) {
              const input = item.querySelector('input[type="checkbox"]');
              const brandId = input ? input.value : '';
              const name = cleanText(item.querySelector('.imgc')) || item.getAttribute('title') || '';
              const count = cleanText(item.querySelector('.count'));
              const disabled = !!(input?.disabled || item.classList.contains('disabled'));
              const checked = !!input?.checked;

              paramRows.push([
                tabName,
                subSection ? `${tabName} (${subSection})` : tabName,
                'Výběr',
                name,
                count,
                checked ? 'Vybráno' : disabled ? 'Nedostupné (0 ks)' : 'Dostupné',
                brandId ? `prod=${brandId}` : '',
                baseUrl
              ]);
            }
          }
        }
        continue;
      }

      for (const filterEl of groupEl.querySelectorAll('.enumFilter')) {
        const filterId = filterEl.id.replace('filter-', '');
        const filterName = cleanText(filterEl.querySelector(':scope > .name')) || tabName;

        for (const item of filterEl.querySelectorAll('span.chb')) {
          const dataId = item.dataset.id || '';
          const input = item.querySelector('input[type="checkbox"]');
          const nEl = item.querySelector('.n');
          let optName = '';
          if (nEl) {
            const clone = nEl.cloneNode(true);
            clone.querySelectorAll('.grey').forEach((g) => g.remove());
            optName = cleanText(clone);
          }
          const count = cleanText(item.querySelector('.count'));
          const disabled = !!(input?.disabled || item.classList.contains('disabled'));
          const checked = !!input?.checked;

          paramRows.push([
            tabName,
            filterName,
            'Výběr',
            optName,
            count,
            checked ? 'Vybráno' : disabled ? 'Nedostupné (0 ks)' : 'Dostupné',
            filterId && dataId ? `par${filterId}=${dataId}` : '',
            baseUrl
          ]);
        }
      }

      for (const sliderEl of groupEl.querySelectorAll('.sliderFilter')) {
        const filterId = sliderEl.dataset.id || sliderEl.id.replace('filter-', '');
        const filterName = cleanText(sliderEl.querySelector(':scope > .name')) || tabName;
        const minLabel = cleanText(sliderEl.querySelector('.labelMin'));
        const maxLabel = cleanText(sliderEl.querySelector('.labelMax'));
        const rangeVal = sliderEl.dataset.value || '';

        paramRows.push([
          tabName,
          filterName,
          'Posuvník',
          `${minLabel} – ${maxLabel}`,
          '',
          'Rozsah',
          filterId && rangeVal ? `par${filterId}=${rangeVal}` : '',
          baseUrl
        ]);
      }
    }

    if (openedByUs) {
      const closeBtn = dialog.querySelector('#closeParametrizationDialog, .close');
      if (closeBtn) closeBtn.click();
    }

    const headers = [
      'Zalozka',
      'Parametr',
      'Typ',
      'Hodnota',
      'Pocet_polozek',
      'Stav',
      'URL_parametr',
      'Zakladni_URL_kategorie'
    ];

    downloadCsv(headers, paramRows, 'alza_parametry');
    statusEl.style.color = '#4ade80';
    statusEl.textContent = `Parametry: ${paramRows.length} voleb → CSV staženo`;
  }

  function createPanel() {
    if (document.getElementById('alza-ai-exporter')) return;

    const panel = document.createElement('div');
    panel.id = 'alza-ai-exporter';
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
        <span>Alza Exporter v2.1</span>
        <span id="alza-exp-count" style="color:#a1a1aa;font-weight:400;">0 ks</span>
      </div>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;color:#d4d4d8;user-select:none;">
        <input type="checkbox" id="alza-chk-no-used" checked style="accent-color:#2563eb;cursor:pointer;">
        <span>Ignorovat rozbalené / zánovní</span>
      </label>
      <div id="alza-exp-status" style="color:#a1a1aa;font-size:11px;">Připraveno</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button id="alza-btn-all" style="flex:1;background:#2563eb;color:#fff;border:none;border-radius:6px;padding:6px 8px;cursor:pointer;font-weight:600;">Načíst vše &amp; CSV</button>
        <button id="alza-btn-now" style="background:#27272a;color:#e4e4e7;border:1px solid #3f3f46;border-radius:6px;padding:6px 8px;cursor:pointer;">Jen načtené</button>
        <button id="alza-btn-stop" style="display:none;background:#dc2626;color:#fff;border:none;border-radius:6px;padding:6px 8px;cursor:pointer;font-weight:600;">Stop</button>
      </div>
      <button id="alza-btn-params" style="width:100%;background:#27272a;color:#93c5fd;border:1px solid #3f3f46;border-radius:6px;padding:5px 8px;cursor:pointer;font-weight:500;">Export parametrů (CSV)</button>
    `;

    document.body.appendChild(panel);

    const statusEl = panel.querySelector('#alza-exp-status');
    const countEl = panel.querySelector('#alza-exp-count');
    const chkNoUsed = panel.querySelector('#alza-chk-no-used');
    const btnAll = panel.querySelector('#alza-btn-all');
    const btnNow = panel.querySelector('#alza-btn-now');
    const btnStop = panel.querySelector('#alza-btn-stop');
    const btnParams = panel.querySelector('#alza-btn-params');

    const updateVisibilityAndCount = () => {
      const cards = getCards();
      const hasParams = !![...document.querySelectorAll('a, button')].find(
        (el) => isVisible(el) && cleanText(el) === 'Všechny parametry'
      );

      if (cards.length === 0 && !hasParams) {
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
        const total = getTotalAvailableCount();
        clicks++;
        statusEl.textContent = total
          ? `Klik ${clicks}… (${beforeCount} / ${total} ks)`
          : `Klik ${clicks}… (načteno ${beforeCount} ks)`;

        btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
        await sleep(250);
        btn.click();

        const added = await waitForNewCards(beforeCount, 10000);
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
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createPanel);
  } else {
    createPanel();
  }
})();
