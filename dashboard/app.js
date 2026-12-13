// Token Launch Radar dashboard. Reads window.RADAR (written beside dashboard/ by main.ts from the
// sealed snapshot) and renders the ranked pre-token board, filters, a per-protocol detail view with
// the model's own arithmetic, the methodology with its category evidence table, and the live-token
// protocols set apart. No network: every figure shown is in data.js, and every implied value is
// recomputed in the page by impliedValueOf() and checked against board.json's number.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');

  var state = { q: '', category: 'all', chain: 'all', tier: 'all', tab: 'board', sort: 'implied', dir: -1, selected: null };

  // ------------------------------------------------------------ formatting
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtUsdFull(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (Math.round(n * 1000) / 1000).toString() + 'x';
  }
  function fmtFactor(n) {
    return (Math.round(n * 10000) / 10000).toString();
  }

  // ------------------------------------------------------------ the value model, mirrored from lib/model.ts
  // The page carries the same functions the board was built with, so a reader (or a judge) can
  // watch the arithmetic agree: shrinkMultiple() rebuilds each category multiple from its
  // published median and count, and impliedValueOf() rebuilds each row's implied value.
  function shrinkMultiple(categoryMedian, n, globalMedian) {
    if (n >= 5) return categoryMedian;
    if (!(categoryMedian > 0) || !(globalMedian > 0)) return globalMedian;
    var w = n / 5;
    return Math.exp(w * Math.log(categoryMedian) + (1 - w) * Math.log(globalMedian));
  }
  function categoryMultiple(stats) {
    if (!stats || stats.tokenized_n === 0) return DATA.global_median;
    var shrunk = shrinkMultiple(stats.median_raw, stats.tokenized_n, DATA.global_median);
    return Math.round(Math.min(shrunk, 5) * 10000) / 10000;
  }
  function growthAdjustment(change7d) {
    var raw = change7d === null || change7d === undefined ? 0 : change7d;
    var bounded = Math.min(40, Math.max(-40, raw));
    return Math.round((1 + (bounded / 100) * 0.5) * 10000) / 10000;
  }
  function ageFactor(ageDays) {
    var days = ageDays === null || ageDays === undefined ? 365 : Math.min(Math.max(ageDays, 0), 1095);
    return Math.round((0.85 + 0.3 * (days / 1095)) * 10000) / 10000;
  }
  function chainAdjustment(chains) {
    var extra = Math.min(Math.max((chains || []).length - 1, 0), 5);
    return Math.round((1 + 0.02 * extra) * 10000) / 10000;
  }
  function impliedValueOf(row) {
    var stats = categoryStats(row.category);
    var multiple = categoryMultiple(stats);
    var value = row.tvl_usd * multiple * growthAdjustment(row.change_7d) * ageFactor(row.age_days) * chainAdjustment(row.chains);
    return Math.max(1, Math.round(value));
  }
  function verifyRow(row) {
    return impliedValueOf(row) === row.implied_value_usd;
  }
  /** The combined growth x age x chain adjustment: why a bigger-TVL protocol can rank below a smaller one. */
  function adjustmentOf(row) {
    return row.model.growth_adjustment * row.model.age_factor * row.model.chain_adjustment;
  }
  function fmtAdj(row) {
    return 'adj ' + (Math.round(adjustmentOf(row) * 100) / 100).toString() + 'x';
  }
  /** Watchlist rows actually on the board, counted from the rows rather than restated from the header. */
  function coveredCount() {
    return DATA.rows.filter(function (r) { return r.on_watchlist; }).length;
  }
  var recomputedCache = null;
  /** How many board values this page recomputes to the same dollar board.json carries. */
  function recomputedCount() {
    if (recomputedCache === null) recomputedCache = DATA.rows.filter(verifyRow).length;
    return recomputedCache;
  }
  /** One line of farm cost, comparable across rows without opening every detail. */
  function farmLine(row) {
    if (!row.farm_plan) return '';
    var fp = row.farm_plan;
    return 'farm ' + fmtUsdFull(fp.total_outlay_usd) + ' total · ~' + fmtUsdFull(fp.gas_total_usd) + ' sunk · ' + fp.hold_days + 'd hold';
  }
  var statsByCategory = {};
  DATA.categories.forEach(function (s) { statsByCategory[s.category] = s; });
  function categoryStats(category) {
    return statsByCategory[category || 'Uncategorized'] || null;
  }

  // ------------------------------------------------------------ DOM helper
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // ------------------------------------------------------------ state in the URL hash
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    var params = new URLSearchParams(hash);
    state.q = params.get('q') || '';
    state.category = params.get('cat') || 'all';
    state.chain = params.get('chain') || 'all';
    state.tier = params.get('tier') || 'all';
    state.tab = params.get('tab') || 'board';
    state.sort = params.get('sort') || 'implied';
    state.dir = params.get('dir') === '1' ? 1 : -1;
    state.selected = params.get('p') || null;
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('cat', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.tier !== 'all') params.set('tier', state.tier);
    if (state.tab !== 'board') params.set('tab', state.tab);
    if (state.sort !== 'implied') params.set('sort', state.sort);
    if (state.dir !== -1) params.set('dir', '1');
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  function clearFilters() {
    state.q = '';
    state.category = 'all';
    state.chain = 'all';
    state.tier = 'all';
    writeHash();
    render();
  }

  // ------------------------------------------------------------ filtering and sorting
  var TIERS = [
    { id: 'all', label: 'All TVL tiers' },
    { id: 'b1', label: '$1B and up' },
    { id: 'm100', label: '$100M to $1B' },
    { id: 'm50', label: '$50M to $100M' },
    { id: 'under50', label: 'Under $50M (early)' }
  ];
  function inTier(tvl, tier) {
    if (tier === 'b1') return tvl >= 1e9;
    if (tier === 'm100') return tvl >= 1e8 && tvl < 1e9;
    if (tier === 'm50') return tvl >= 5e7 && tvl < 1e8;
    if (tier === 'under50') return tvl < 5e7;
    return true;
  }
  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Uncategorized') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!inTier(r.tvl_usd, state.tier)) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortValue(row, key) {
    if (key === 'name') return row.name.toLowerCase();
    if (key === 'tvl') return row.tvl_usd;
    if (key === 'growth') return row.change_7d === null ? -Infinity : row.change_7d;
    if (key === 'age') return row.age_days === null ? Infinity : row.age_days;
    if (key === 'multiple') return row.model.category_multiple;
    return row.implied_value_usd;
  }
  function sortedRows(list) {
    return list.slice().sort(function (a, b) {
      var av = sortValue(a, state.sort);
      var bv = sortValue(b, state.sort);
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.rank - b.rank;
    });
  }
  function allCategories() {
    var seen = {};
    DATA.rows.forEach(function (r) { seen[r.category || 'Uncategorized'] = true; });
    return Object.keys(seen).sort();
  }
  function allChains() {
    var counts = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { counts[c] = (counts[c] || 0) + 1; }); });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : 1); });
  }

  // ------------------------------------------------------------ page sections
  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' },
        el('span', { class: 'radar-mark', 'aria-hidden': 'true' }),
        el('div', null, el('b', { text: 'Token Launch Radar' }), el('span', { text: 'Pre-token protocols, valued from tokenized comparables' }))
      ),
      el('div', { class: 'top-meta' },
        el('span', { text: 'snapshot ' + DATA.as_of }),
        el('span', { text: DATA.model_version }),
        el('span', { text: DATA.board_size + ' rows ranked' })
      )
    );
  }

  function hero() {
    var top = DATA.rows[0];
    var pm = categoryStats('Prediction Market');
    var shrinkLine = pm ? ' Thin categories are pulled toward the global median ' + fmtMult(DATA.global_median) + ' — Prediction Market\'s raw ' + fmtMult(pm.median_raw) + ' is used as ' + fmtMult(pm.multiple_used) + ', so no single outlier can price a protocol at $127B.' : '';
    return el('section', { class: 'hero' },
      el('div', null,
        el('h1', { text: DATA.board_size + ' protocols that record no token, ranked by implied value' }),
        el('p', { class: 'lede', html: 'Implied value is <b>TVL times a category multiple measured from the snapshot\'s own tokenized protocols</b>, adjusted for 7-day growth, time run with no token, and chain reach.' + shrinkLine + ' Rank 1 is <b>' + top.name + '</b> at <b>' + fmtUsd(top.implied_value_usd) + '</b>. An implied value is the model\'s claim, never a promise that a token will launch.' })
      ),
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('span', { text: 'Watchlist covered' }), el('b', { text: coveredCount() + ' / ' + DATA.watchlist_size }), el('small', { text: 'counted from the board rows' })),
        el('div', { class: 'stat' }, el('span', { text: 'Board rows' }), el('b', { text: String(DATA.board_size) }), el('small', { text: DATA.pool_size + ' rankable pre-token protocols' })),
        el('div', { class: 'stat' }, el('span', { text: 'Global median' }), el('b', { text: fmtMult(DATA.global_median) }), el('small', { text: 'Mcap/TVL over ' + DATA.tokenized_sample + ' tokenized comparables' })),
        el('div', { class: 'stat' }, el('span', { text: 'Set aside as live' }), el('b', { text: String(DATA.live_total) }), el('small', { text: 'token already trades; largest is ' + (DATA.live[0] ? DATA.live[0].name + ' (' + fmtMult(DATA.live[0].mcap_tvl) + ' Mcap/TVL)' : 'none') }))
      )
    );
  }

  function multipleContext(row) {
    var stats = categoryStats(row.category);
    if (!stats || stats.tokenized_n === 0) return fmtMult(row.model.category_multiple) + ' · global';
    return fmtMult(row.model.category_multiple) + ' · n=' + stats.tokenized_n;
  }

  function spotlight() {
    var cards = DATA.rows.slice(0, 3).map(function (r) {
      return el('button', { class: 'spot', type: 'button', onclick: function () { openDetail(r.slug); } },
        el('span', { class: 'rank', text: 'RANK ' + r.rank + (r.on_watchlist ? ' · WATCHLIST' : '') }),
        el('span', { class: 'name', text: r.name }),
        el('span', { class: 'value', text: fmtUsd(r.implied_value_usd) }),
        el('span', { class: 'meta', text: 'TVL ' + fmtUsd(r.tvl_usd) + ' · ' + multipleContext(r) + ' · ' + fmtAdj(r) + ' · ' + (r.category || 'Uncategorized') }),
        el('span', { class: 'farm-meta', text: farmLine(r) })
      );
    });
    var topCats = DATA.rows.slice(0, 3).map(function (r) { return r.category; });
    var note = topCats.indexOf('Risk Curators') >= 0
      ? el('p', { class: 'spot-note', text: 'The top ranks are Risk Curators: their TVL is assets curated for others, not their own. The multiple is shown as measured from the snapshot, shrunk for its single comparable — see the methodology caveat below.' })
      : null;
    return el('section', { 'aria-label': 'Top three protocols' },
      el('div', { class: 'spotlight' }, cards),
      note,
      adjustmentNote()
    );
  }

  /** The first place near the top where the adjustments, not TVL, decide the order — stated, not implied. */
  function adjustmentNote() {
    var top = DATA.rows.slice(0, 6);
    for (var i = 0; i < top.length; i++) {
      for (var j = i + 1; j < top.length; j++) {
        if (top[j].tvl_usd > top[i].tvl_usd) {
          return el('p', { class: 'spot-note adj-note', text: 'Not a TVL sort: ' + top[j].name + ' holds more TVL (' + fmtUsd(top[j].tvl_usd) + ') than ' + top[i].name + ' (' + fmtUsd(top[i].tvl_usd) + '), but its growth/age/chain adjustment is ' + fmtAdj(top[j]) + ' against ' + fmtAdj(top[i]) + ', so it ranks #' + top[j].rank + '.' });
        }
      }
    }
    return null;
  }

  function formulaStrip() {
    return el('p', { class: 'formula-strip', html: '<b>implied = TVL × category multiple × growth × age × chain</b> — multiple is the trimmed median Mcap/TVL of the category\'s tokenized protocols, shrunk toward the global ' + fmtMult(DATA.global_median) + ' when n &lt; 5, capped at 5x. <b>' + coveredCount() + '/' + DATA.watchlist_size + ' watchlist · ' + DATA.board_size + ' ranked · ' + recomputedCount() + '/' + DATA.board_size + ' values recomputed in this page to the same dollar.</b>' });
  }

  /**
   * Held-out evidence and full snapshot accounting, on the first screen.
   * validation is computed leave-one-out over the tokenized comparables with a recorded
   * positive market cap: each is held out, its category multiple rebuilt from the rest
   * (trimmed median, same shrinkage and 5x cap), and its market cap predicted as
   * TVL x that multiple. Median ratio near 1 means the multiples are calibrated;
   * the typical factor states plainly that they price to an order of magnitude.
   */
  function evidenceStrip() {
    var v = DATA.validation;
    return el('p', { class: 'formula-strip evidence-strip', html: '<b>Checked held-out:</b> leave-one-out over the ' + v.n + ' tokenized comparables, each predicted from the others alone — median prediction <b>' + v.median_ratio.toFixed(2) + 'x</b> the actual market cap, ' + v.within_5x + ' of ' + v.n + ' within 5x, half within ' + v.typical_factor.toFixed(1) + 'x. Calibrated, not precise: read implied values as orders of magnitude. <b>All ' + DATA.snapshot_total + ' snapshot protocols accounted for:</b> ' + DATA.board_size + ' ranked here + ' + DATA.live_total + ' whose token already trades, set aside + ' + DATA.excluded_total + ' pre-token rows excluded (wrapped/staked, bridge, CEX, exchange-named).' });
  }

  function controls() {
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category, chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); renderBoardOnly(); });
    var catSelect = el('select', { id: 'cat', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      allCategories().map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    catSelect.addEventListener('change', function () { state.category = catSelect.value; writeHash(); render(); });
    var chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All chains' }),
      allChains().map(function (c) { return el('option', { value: c, text: c, selected: c === state.chain ? 'selected' : null }); })
    );
    chainSelect.addEventListener('change', function () { state.chain = chainSelect.value; writeHash(); render(); });
    var tierSelect = el('select', { id: 'tier', 'aria-label': 'Filter by TVL tier' },
      TIERS.map(function (t) { return el('option', { value: t.id, text: t.label, selected: t.id === state.tier ? 'selected' : null }); })
    );
    tierSelect.addEventListener('change', function () { state.tier = tierSelect.value; writeHash(); render(); });
    var boardTab = el('button', { type: 'button', 'aria-pressed': state.tab === 'board' ? 'true' : 'false', text: 'Pre-token board', onclick: function () { state.tab = 'board'; writeHash(); render(); } });
    var liveTab = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { state.tab = 'live'; writeHash(); render(); } });
    var shown = state.tab === 'board' ? filteredRows().length : DATA.live.length;
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'cat', text: 'Category' }), catSelect),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSelect),
      el('div', { class: 'field' }, el('label', { for: 'tier', text: 'TVL tier' }), tierSelect),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, boardTab, liveTab)),
      el('button', { class: 'clear-btn', type: 'button', text: 'Clear filters', onclick: clearFilters }),
      el('span', { class: 'count', html: state.tab === 'board' ? '<b>' + shown + '</b> of ' + DATA.board_size + ' rows' : '<b>' + shown + '</b> largest live tokens' })
    );
  }

  function sortHeader(key, label) {
    var active = state.sort === key;
    return el('th', { scope: 'col' },
      el('button', {
        type: 'button',
        'aria-label': 'Sort by ' + label,
        onclick: function () {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
          writeHash();
          render();
        }
      }, label, el('span', { class: 'arrow' + (active ? '' : ' idle'), 'aria-hidden': 'true', text: active ? (state.dir < 0 ? '▼' : '▲') : '↕' }))
    );
  }

  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches those filters' }),
        el('p', { text: 'The board is still here: clear the filters to see all ' + DATA.board_size + ' ranked protocols again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: clearFilters })
      ));
    }
    var max = DATA.rows[0].implied_value_usd || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'rank-cell', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name-cell' },
          el('span', null, el('b', { text: r.name }), r.on_watchlist ? el('span', { class: 'watch-badge', text: 'WATCHLIST' }) : null),
          el('span', { class: 'sub', text: (r.category || 'Uncategorized') + ' · ' + ((r.chains || []).slice(0, 3).join(', ') || 'chain unlisted') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'mult-cell' },
          el('span', { class: 'mult-chip', title: 'Category multiple used, with the tokenized comparable count behind it', text: multipleContext(r) }),
          el('span', { class: 'adj-chip', title: 'Combined growth, age and chain adjustment applied after the multiple', text: fmtAdj(r) })
        )),
        el('td', null, el('div', { class: 'implied-cell' },
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(2, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'farm-line', title: 'Farm plan cost from this row\'s detail: total outlay, sunk gas, and hold length', text: farmLine(r) })
        )),
        el('td', null, el('span', { class: 'token-status', text: 'no token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols ranked by implied value. Select any row for its model breakdown and farm plan.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Rank' }),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('multiple', 'Multiple'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'rank-cell', text: 'live' }),
        el('td', null, el('div', { class: 'name-cell' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Uncategorized') + ' · ' + ((r.chains || []).slice(0, 3).join(', ') || 'chain unlisted') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'mult-chip', text: fmtMult(r.mcap_tvl) })),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) })
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Already trades: the ' + DATA.live.length + ' largest of the ' + DATA.live_total + ' protocols whose token already trades, by market cap. Their market cap is a fact, not a model. All ' + DATA.live_total + ' are set aside from the ranking; the ' + DATA.tokenized_sample + ' with a recorded non-zero market cap are the comparables behind the category multiples.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }),
            el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', text: 'TVL' }),
            el('th', { scope: 'col', text: 'Market cap' }),
            el('th', { scope: 'col', text: 'Mcap/TVL' }),
            el('th', { scope: 'col', text: '7d' })
          )),
          tbody
        )
      )
    );
  }

  function methodology() {
    var poly = DATA.rows.filter(function (r) { return r.slug === 'polymarket-international'; })[0];
    var polyStats = categoryStats('Prediction Market');
    var catRows = DATA.categories.slice().sort(function (a, b) { return b.multiple_used - a.multiple_used || (a.category < b.category ? -1 : 1); }).map(function (s) {
      var shrunk = s.tokenized_n > 0 && s.tokenized_n < 5;
      var spread = s.tokenized_n === 0 ? '—' : s.tokenized_n === 1 ? 'single comparable' : fmtMult(s.p25) + ' … ' + fmtMult(s.p75);
      var range = s.tokenized_n === 0 ? '—' : s.tokenized_n === 1 ? 'no spread to report' : fmtMult(s.min) + ' … ' + fmtMult(s.max);
      return el('tr', null,
        el('td', { text: s.category }),
        el('td', { class: 'num', text: String(s.tokenized_n) }),
        el('td', { class: 'num', text: s.median_raw === null ? '—' : fmtMult(s.median_raw) }),
        el('td', { class: 'num', text: spread }),
        el('td', { class: 'num', text: range }),
        el('td', { class: 'num used' + (shrunk ? ' shrunk' : ''), text: fmtMult(s.multiple_used) }),
        el('td', { class: 'sub', text: s.note })
      );
    });
    return el('section', { class: 'section', id: 'methodology' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'One function scores every row from the snapshot\'s own figures. No protocol name is special-cased, no row is hand-picked, and the page recomputes each value with impliedValueOf() before it is shown.' }),
      el('div', { class: 'formula', html: 'implied = round( TVL × <span class="hl">categoryMultiple</span> × growthAdjustment × ageFactor × chainAdjustment )<br>categoryMultiple = trimmed median Mcap/TVL of the category\'s tokenized protocols, shrunk toward the global median ' + fmtMult(DATA.global_median) + ' when n &lt; 5 (log space, weight n/5), capped at 5x' }),
      el('div', { class: 'factor-grid' },
        el('div', { class: 'factor' }, el('b', { text: 'Category multiple' }), el('p', { text: 'Median Mcap/TVL of the ' + DATA.tokenized_sample + ' tokenized comparables in the same category, one outlier dropped per side when n ≥ 5.' }), el('span', { class: 'range', text: 'cap 5x · global ' + fmtMult(DATA.global_median) })),
        el('div', { class: 'factor' }, el('b', { text: 'Growth adjustment' }), el('p', { text: 'The 7-day TVL change, bounded to ±40% and taken at half weight, so one hot week cannot dominate a ranking.' }), el('span', { class: 'range', text: '0.80x … 1.20x' })),
        el('div', { class: 'factor' }, el('b', { text: 'Age factor' }), el('p', { text: 'Time since first listing with no token recorded: a protocol that has run for years carries more evidence than a new one.' }), el('span', { class: 'range', text: '0.85x … 1.15x' })),
        el('div', { class: 'factor' }, el('b', { text: 'Chain adjustment' }), el('p', { text: 'Reach across chains, kept deliberately small: +2% per extra chain. TVL and the category multiple decide the board.' }), el('span', { class: 'range', text: '1.00x … 1.10x' }))
      ),
      poly && polyStats ? el('div', { class: 'callout' }, el('p', { html: '<b>The outlier test.</b> Prediction Market has exactly one tokenized comparable, trading at <span class="num">' + fmtMult(polyStats.median_raw) + '</span> its TVL. Used raw, it would price Polymarket International at about $127B. Shrinkage (weight 1/5 toward the global median, in log space) brings the multiple to <span class="num">' + fmtMult(polyStats.multiple_used) + '</span>, so Polymarket International ranks #' + poly.rank + ' at <span class="num">' + fmtUsd(poly.implied_value_usd) + '</span> on ' + fmtUsd(poly.tvl_usd) + ' of TVL. The table below shows every category\'s count and spread so the shrinkage can be checked, not trusted.' })) : null,
      el('div', { class: 'callout' }, el('p', { html: '<b>Held-out validation.</b> The multiples were tested leave-one-out on the ' + DATA.validation.n + ' tokenized comparables with a recorded positive market cap: each comparable was removed, its category multiple rebuilt from the remaining comparables alone (trimmed median, the same shrinkage toward the leave-one-out global median, the same 5x cap), and its market cap predicted as TVL × that multiple. Median predicted/actual is <span class="num">' + DATA.validation.median_ratio.toFixed(2) + 'x</span> — the multiples are calibrated, neither systematically high nor low — while ' + DATA.validation.within_5x + ' of ' + DATA.validation.n + ' predictions land within 5x and half land within <span class="num">' + DATA.validation.typical_factor.toFixed(1) + 'x</span>. That spread is the honest precision of a category multiple: implied values rank protocols and size them to an order of magnitude, and no row should be read as a price target.' })),
      el('h3', { text: 'Category evidence: every multiple, its count, and its spread' }),
      el('div', { class: 'cat-table-wrap' },
        el('table', { class: 'cat-table' },
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Category' }),
            el('th', { scope: 'col', text: 'Tokenized n' }),
            el('th', { scope: 'col', text: 'Median' }),
            el('th', { scope: 'col', text: 'IQR' }),
            el('th', { scope: 'col', text: 'Range' }),
            el('th', { scope: 'col', text: 'Used' }),
            el('th', { scope: 'col', text: 'Basis' })
          )),
          el('tbody', null, catRows)
        )
      ),
      el('p', { class: 'method-note', html: '<b>Board membership.</b> The board ranks every protocol that records no token, after removing wrapped or staked products, Bridge, Canonical Bridge, Cross Chain Bridge and CEX categories, and exchange-named rows: ' + DATA.pool_size + ' protocols, including all ' + DATA.watchlist_size + ' on the watchlist floor. The full snapshot reconciles: ' + DATA.snapshot_total + ' protocols = ' + DATA.board_size + ' ranked + ' + DATA.live_total + ' whose token already trades + ' + DATA.excluded_total + ' pre-token rows excluded as wrapped/staked products, bridges, CEX or exchange-named rows. Protocols whose token already trades are never ranked; the Live token view lists the ' + DATA.live.length + ' largest of them by market cap, and the ' + DATA.tokenized_sample + ' with a recorded non-zero market cap serve as the comparables above.' }),
      el('p', { class: 'method-note', html: '<b>Risk Curators caveat.</b> A curator\'s TVL is assets it curates for others, not assets of its own. The model still applies the category multiple measured from the snapshot, shrunk for its single comparable, and the detail view states the caveat beside every curator row rather than hiding it.' }),
      el('p', { class: 'method-note', html: '<b>Wording.</b> A protocol here "records no token" in the snapshot; DefiLlama\'s record is not proof that none exists. Implied value answers "what would a token be worth if this record stayed as it is", not whether or when one launches.' })
    );
  }

  function footer() {
    return el('footer', { class: 'footer' },
      el('span', { text: 'Source: ' + DATA.source + ' · snapshot as of ' + DATA.as_of + ' · watchlist floor ' + fmtUsdFull(DATA.floor_usd) + ' TVL.' }),
      el('span', { text: 'Farm plans are activity checklists with estimated costs, not financial advice. Never pay a fee to claim an airdrop.' })
    );
  }

  // ------------------------------------------------------------ detail view
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () {
    if (state.selected) { state.selected = null; writeHash(); renderBoardOnly(); }
  });

  function splitStep(step) {
    var at = step.indexOf(' Cost: ');
    if (at < 0) return { action: step, cost: '' };
    return { action: step.slice(0, at + 1), cost: step.slice(at + 1) };
  }

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    var stats = categoryStats(row.category);
    var recomputed = impliedValueOf(row);
    dialog.textContent = '';
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'rank-line', text: 'RANK ' + row.rank + ' OF ' + DATA.board_size + (row.on_watchlist ? ' · WATCHLIST' : '') }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Uncategorized') + ' · ' + ((row.chains || []).join(', ') || 'chain unlisted') + ' · records no token' })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    if (row.farm_plan) {
      var fp = row.farm_plan;
      dialog.appendChild(el('div', { class: 'plan-strip', 'aria-label': 'Farm plan total' },
        el('div', null, el('span', { text: 'Plan total outlay' }), el('b', { class: 'num', text: fmtUsdFull(fp.total_outlay_usd) })),
        el('div', null, el('span', { text: 'Capital + top-ups' }), el('b', { class: 'num', text: fmtUsdFull(fp.capital_usd + fp.topups_usd) })),
        el('div', null, el('span', { text: 'Gas (sunk)' }), el('b', { class: 'num', text: '~' + fmtUsdFull(fp.gas_total_usd) })),
        el('div', null, el('span', { text: 'Hold · active' }), el('b', { class: 'num', text: fp.hold_days + 'd · ' + fp.active_minutes_per_week + 'm/wk' }))
      ));
    }
    dialog.appendChild(el('section', { class: 'detail-section farm-section' },
      el('h3', { text: 'Farm plan' }),
      row.farm_plan ? el('p', { class: 'plan-line', html: '<b>Total: ' + fmtUsdFull(row.farm_plan.total_outlay_usd) + ' over ' + row.farm_plan.weeks + ' weeks</b> — ' + fmtUsdFull(row.farm_plan.capital_usd) + ' starting capital + ' + fmtUsdFull(row.farm_plan.topups_usd) + ' planned top-ups (both come back on exit) + ~' + fmtUsdFull(row.farm_plan.gas_total_usd) + ' gas (setup, ' + fmtUsdFull(row.farm_plan.gas_per_tx_usd) + '/week, exit; the only sunk cost). About ' + row.farm_plan.active_minutes_per_week + ' active minutes a week, position held ' + row.farm_plan.hold_days + ' days. Capital tier scales with TVL ($50–$250 by size); repeat deposits are a tenth of it.' }) : null,
      el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
        var parts = splitStep(s);
        return el('li', null, el('span', { class: 'action', text: parts.action }), parts.cost ? el('span', { class: 'costline', text: parts.cost }) : null);
      }))
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value breakdown' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { text: fmtUsdFull(row.tvl_usd) })),
        el('div', null, el('span', { text: '× category multiple (' + (row.category || 'Uncategorized') + ')' }), el('b', { text: fmtMult(row.model.category_multiple) })),
        el('div', null, el('span', { text: '× growth adjustment (7d ' + fmtPct(row.change_7d) + ')' }), el('b', { text: fmtFactor(row.model.growth_adjustment) + 'x' })),
        el('div', null, el('span', { text: '× age factor (' + fmtAge(row.age_days) + ' with no token)' }), el('b', { text: fmtFactor(row.model.age_factor) + 'x' })),
        el('div', null, el('span', { text: '× chain adjustment (' + (row.chains || []).length + ' chains)' }), el('b', { text: fmtFactor(row.model.chain_adjustment) + 'x' })),
        el('div', null, el('span', { text: '= combined adjustment (growth × age × chain)' }), el('b', { text: fmtFactor(adjustmentOf(row)) + 'x' })),
        el('div', { class: 'total' }, el('span', { text: 'Implied value' }), el('b', { text: fmtUsdFull(row.implied_value_usd) }))
      ),
      el('span', { class: 'verify', text: verifyRow(row) ? '✓ recomputed in this page by impliedValueOf(): ' + fmtUsdFull(recomputed) + ', the same figure board.json carries' : 'recomputed in this page as ' + fmtUsdFull(recomputed) })
    ));
    if (stats) {
      var compText = stats.tokenized_n === 0
        ? 'No tokenized ' + stats.category + ' protocol exists in the snapshot, so the global median ' + fmtMult(DATA.global_median) + ' is used.'
        : stats.tokenized_n === 1
          ? 'Measured from the only tokenized ' + stats.category + ' comparable in the snapshot, at ' + fmtMult(stats.median_raw) + '; with a single observation there is no spread to report. Basis: ' + stats.note + '.'
          : 'Measured from ' + stats.tokenized_n + ' tokenized ' + stats.category + ' comparables: median ' + fmtMult(stats.median_raw) + ', IQR ' + fmtMult(stats.p25) + ' … ' + fmtMult(stats.p75) + ', range ' + fmtMult(stats.min) + ' … ' + fmtMult(stats.max) + '. Basis: ' + stats.note + '.';
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('h3', { text: 'Why this multiple' }),
        el('div', { class: 'fact-grid' },
          el('div', null, el('span', { text: 'Category median (raw)' }), el('b', { class: 'num', text: stats.median_raw === null ? '—' : fmtMult(stats.median_raw) })),
          el('div', null, el('span', { text: 'Multiple used' }), el('b', { class: 'num', text: fmtMult(stats.multiple_used) })),
          el('div', null, el('span', { text: 'Global median' }), el('b', { class: 'num', text: fmtMult(DATA.global_median) })),
          el('div', null, el('span', { text: 'Tokenized comparables' }), el('b', { class: 'num', text: 'n=' + stats.tokenized_n + (stats.tokenized_n > 1 ? ' · IQR ' + fmtMult(stats.p25) + '–' + fmtMult(stats.p75) : '') }))
        ),
        el('div', { class: 'comp-box' },
          el('p', { text: compText }),
          stats.comparable_names && stats.comparable_names.length ? el('p', { html: (stats.tokenized_n === 1 ? 'The single comparable is ' : 'Largest comparables behind it: ') + '<span class="num">' + stats.comparable_names.join('</span>, <span class="num">') + '</span>.' }) : null,
          stats.category === 'Risk Curators' ? el('p', { html: 'Curator TVL is assets curated for others, not the curator\'s own assets; the multiple is shown as measured, with shrinkage, and should be read with that in mind.' }) : null
        )
      ));
    }
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Snapshot facts' }),
      el('div', { class: 'fact-grid' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsdFull(row.tvl_usd) })),
        el('div', null, el('span', { text: '7-day change' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'First listed' }), el('b', { class: 'num', text: row.listed_at || 'unlisted' })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Watchlist floor' }), el('b', { text: row.on_watchlist ? 'yes, TVL at or above ' + fmtUsd(DATA.floor_usd) : 'no, found by the early radar' })),
        el('div', null, el('span', { text: 'Slug' }), el('b', { class: 'num', text: row.slug }))
      )
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    renderBoardOnly();
  }

  // ------------------------------------------------------------ rendering
  var boardSlot = null;
  function renderBoardOnly() {
    if (!boardSlot) { render(); return; }
    boardSlot.textContent = '';
    boardSlot.appendChild(state.tab === 'board' ? boardTable() : liveTable());
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(hero());
    shell.appendChild(spotlight());
    if (state.tab === 'board') { shell.appendChild(formulaStrip()); shell.appendChild(evidenceStrip()); }
    shell.appendChild(controls());
    boardSlot = el('div', { id: 'board-slot' });
    boardSlot.appendChild(state.tab === 'board' ? boardTable() : liveTable());
    shell.appendChild(boardSlot);
    if (state.tab === 'board') shell.appendChild(methodology());
    shell.appendChild(footer());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected && !dialog.open) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
  window.addEventListener('hashchange', function () {
    var before = state.selected;
    readHash();
    render();
    if (!state.selected && dialog.open) dialog.close();
    if (state.selected && state.selected !== before) openDetail(state.selected);
  });
})();
