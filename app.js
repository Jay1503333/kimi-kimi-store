/* Kimi-Kimi store: a custom front end for the Tebex Headless API.
   Packages, baskets, Steam sign-in and checkout all run on Tebex; this file only draws the page. */
(function () {
  'use strict';

  const CFG = window.KIMI_STORE || {};
  const TOKEN = CFG.publicToken;
  const API = 'https://headless.tebex.io/api';
  const SITE = location.origin + location.pathname;
  const LS_BASKET = 'kimi_basket_ident';
  const LS_PENDING = 'kimi_pending_pkg';

  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(kid));
    return n;
  };
  const svg = (paths, cls) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    if (cls) s.setAttribute('class', cls);
    s.innerHTML = paths;
    return s;
  };
  const ICON_CHECK = '<path d="M4 12l5 5L20 6"/>';
  const ICON_TRASH = '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>';

  const money = (v, cur) => {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur || 'USD' }).format(v); }
    catch (e) { return (cur || '$') + ' ' + Number(v).toFixed(2); }
  };

  // ---------------- toast ----------------
  let toastTimer;
  function toast(msg, ms = 3500) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }

  // ---------------- API ----------------
  async function api(url, opts = {}) {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty body */ }
    if (!res.ok) {
      const msg = (data && (data.detail || data.message || data.error_message || data.title)) || ('Request failed (' + res.status + ')');
      const err = new Error(msg); err.status = res.status; err.data = data; throw err;
    }
    return data;
  }
  const acct = (p) => API + '/accounts/' + encodeURIComponent(TOKEN) + p;

  // ---------------- basket ----------------
  let basket = null;

  async function loadBasket() {
    const ident = localStorage.getItem(LS_BASKET);
    if (!ident) { basket = null; return null; }
    try {
      const r = await api(acct('/baskets/' + encodeURIComponent(ident)));
      basket = r.data;
      if (basket.complete) { localStorage.removeItem(LS_BASKET); basket = null; }
    } catch (e) {
      localStorage.removeItem(LS_BASKET); basket = null;
    }
    return basket;
  }

  async function ensureBasket() {
    if (basket) return basket;
    await loadBasket();
    if (basket) return basket;
    const r = await api(acct('/baskets'), {
      method: 'POST',
      body: { complete_url: SITE + '?done=1', cancel_url: SITE, complete_auto_redirect: true },
    });
    basket = r.data;
    localStorage.setItem(LS_BASKET, basket.ident);
    return basket;
  }

  // how many of a package are already in the basket (matched by numeric id)
  function qtyInBasket(pkg) {
    const line = basketItems().find((l) => String(l.id) === String(pkg.id));
    return line ? ((line.in_basket && line.in_basket.quantity) || 1) : 0;
  }

  async function addToBasket(pkg, qty = 1) {
    const b = await ensureBasket();
    if (!b.username) {
      localStorage.setItem(LS_PENDING, JSON.stringify({ id: String(pkg.ident || pkg.id), qty }));
      return openLogin('Log in with Steam to add ' + pkg.name + ' to your basket.');
    }
    const have = qtyInBasket(pkg);
    if (have > 0 && !pkg.disable_quantity) await setQuantity(pkg.id, have + qty);
    else if (have > 0) { toast(pkg.name + ' is already in your basket'); return; }
    else await postPackage(b.ident, pkg.ident || pkg.id, qty);
    const now = qtyInBasket(pkg);
    toast(now > 1 ? pkg.name + ' added (' + now + ' in basket)' : pkg.name + ' added to your basket');
  }

  async function postPackage(ident, pkgId, qty = 1) {
    const body = { package_id: String(pkgId), quantity: qty };
    let r;
    try {
      r = await api(API + '/baskets/' + encodeURIComponent(ident) + '/packages', { method: 'POST', body });
    } catch (e) {
      if (e.status !== 404) throw e;
      r = await api(acct('/' + encodeURIComponent(ident) + '/packages'), { method: 'POST', body });
    }
    basket = r.data;
    updateBasketCount();
  }

  async function setQuantity(pkgId, qty) {
    if (qty < 1) return removeFromBasket(pkgId);
    const id = encodeURIComponent(basket.ident);
    let r;
    try {
      r = await api(API + '/baskets/' + id + '/packages/' + encodeURIComponent(pkgId), { method: 'PUT', body: { quantity: qty } });
    } catch (e) {
      if (e.status !== 404 && e.status !== 405) throw e;
      r = await api(acct('/' + id + '/packages/' + encodeURIComponent(pkgId)), { method: 'PUT', body: { quantity: qty } });
    }
    // some API versions return the basket, others nothing: re-read to be sure
    if (r && r.data && r.data.ident) basket = r.data; else await loadBasket();
    updateBasketCount();
  }

  async function removeFromBasket(pkgId) {
    const r = await api(API + '/baskets/' + encodeURIComponent(basket.ident) + '/packages/remove', {
      method: 'POST', body: { package_id: pkgId },
    });
    basket = r.data;
    updateBasketCount();
  }

  function basketItems() { return (basket && basket.packages) || []; }

  function updateBasketCount() {
    const n = basketItems().reduce((s, p) => s + ((p.in_basket && p.in_basket.quantity) || 1), 0);
    const c = $('#basketCount');
    c.textContent = n; c.hidden = n === 0;
    const label = $('#accountLabel');
    label.textContent = basket && basket.username ? basket.username : 'Log in';
  }

  // run a basket change from the drawer, keeping the drawer in sync
  async function basketAction(btn, fn) {
    const row = btn.closest('.sheet-body');
    row && row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { await fn(); } catch (e) { toast(e.message); }
    renderBasket();
  }

  // suggestions: things that go with what's in the basket, else cheap popular add-ons
  const PAIRS = [
    [/quarry|pumpjack/i, /survey/i],
    [/quarry|pumpjack/i, /serum/i],
    [/vip|legend/i, /serum/i],
    [/vip|legend/i, /recycler/i],
    [/generator|turbine/i, /tech trash/i],
    [/recycler/i, /scrap/i],
    [/fuel/i, /turbo/i],
  ];
  function suggestions(limit = 3) {
    const inBasket = new Set(basketItems().map((l) => String(l.id)));
    const names = basketItems().map((l) => l.name).join(' | ');
    const pool = [...packagesById.values()].filter((p) => !inBasket.has(String(p.id)) && !isVipPackage(p));
    const picked = [];
    for (const [has, want] of PAIRS) {
      if (!has.test(names)) continue;
      const p = pool.find((x) => want.test(x.name) && !picked.includes(x));
      if (p) picked.push(p);
      if (picked.length >= limit) break;
    }
    const rest = pool.filter((p) => !picked.includes(p)).sort((a, b) => a.total_price - b.total_price);
    for (const p of rest) { if (picked.length >= limit) break; picked.push(p); }
    return picked.slice(0, limit);
  }

  function renderBasket() {
    const body = $('#basketBody');
    body.replaceChildren();
    if (basket && basket.username) body.append(el('p', { class: 'who' }, 'Delivering to ', el('strong', {}, basket.username)));
    const items = basketItems();
    if (!items.length) {
      body.append(el('p', { class: 'empty' }, 'Your basket is empty.'));
      $('#basketTotal').textContent = '-';
      $('#checkoutBtn').disabled = true;
    } else {
      for (const p of items) {
        const qty = (p.in_basket && p.in_basket.quantity) || 1;
        const each = p.in_basket && p.in_basket.price != null ? p.in_basket.price : p.total_price;
        const info = byNumericId.get(String(p.id));
        const fixedQty = info ? info.disable_quantity : false;
        body.append(el('div', { class: 'line' },
          el('div', { class: 'nm' }, p.name, el('small', {}, money(each, basket.currency) + (qty > 1 ? ' each' : ''))),
          el('div', { class: 'qty', role: 'group', 'aria-label': 'Quantity of ' + p.name },
            el('button', { class: 'qty-btn', type: 'button', 'aria-label': qty > 1 ? 'One less ' + p.name : 'Remove ' + p.name,
              onclick: (ev) => basketAction(ev.currentTarget, () => setQuantity(p.id, qty - 1)) }, qty > 1 ? svg('<path d="M5 12h14"/>') : svg(ICON_TRASH)),
            el('span', { class: 'qty-n' }, String(qty)),
            el('button', { class: 'qty-btn', type: 'button', 'aria-label': 'One more ' + p.name, disabled: fixedQty,
              onclick: (ev) => basketAction(ev.currentTarget, () => setQuantity(p.id, qty + 1)) }, svg('<path d="M12 5v14M5 12h14"/>')))));
      }
      $('#basketTotal').textContent = money(basket.total_price, basket.currency);
      $('#checkoutBtn').disabled = !(basket.links && basket.links.checkout);
    }

    const sugg = suggestions(3);
    if (sugg.length && basket && basket.username) {
      body.append(el('h3', { class: 'sugg-title' }, items.length ? 'Players also grab' : 'Popular picks'));
      body.append(el('div', { class: 'sugg' }, sugg.map((p) => el('div', { class: 'sugg-item' },
        el('div', { class: 'sugg-img' }, p.image ? el('img', { src: p.image, alt: '', loading: 'lazy' }) : null),
        el('div', { class: 'sugg-nm' }, p.name),
        el('div', { class: 'amt' }, money(p.total_price, p.currency)),
        el('button', { class: 'btn btn-teal btn-block', type: 'button',
          onclick: (ev) => basketAction(ev.currentTarget, () => addToBasket(p, 1)) }, 'Add')))));
    }
  }

  async function openBasket() {
    await loadBasket();
    updateBasketCount();
    renderBasket();
    if (!$('#basketDialog').open) $('#basketDialog').showModal();
  }

  // ---------------- login (Steam via Tebex) ----------------
  async function openLogin(message) {
    const dlg = $('#loginDialog');
    const box = $('#loginActions');
    $('#loginDialog .sheet-body p').textContent = message || 'Log in with your Steam account so your purchase is delivered to the right player on the server.';
    box.replaceChildren(el('p', { class: 'empty' }, 'Loading...'));
    if (!dlg.open) dlg.showModal();
    try {
      const b = await ensureBasket();
      const r = await api(acct('/baskets/' + encodeURIComponent(b.ident) + '/auth?returnUrl=' + encodeURIComponent(SITE + '?auth=1')));
      const opts = Array.isArray(r) ? r : (r.data || []);
      box.replaceChildren(...opts.map((o) => el('a', { class: 'btn btn-teal btn-block', href: o.url }, svg('<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>'), /rust|steam/i.test(o.name || '') ? 'Log in with Steam' : 'Continue with ' + o.name)));
      if (!opts.length) box.replaceChildren(el('p', { class: 'empty' }, 'Sign-in is not available right now. Please try again shortly.'));
    } catch (e) {
      box.replaceChildren(el('p', { class: 'empty' }, 'Could not start sign-in: ' + e.message));
    }
  }

  function logout() {
    localStorage.removeItem(LS_BASKET);
    localStorage.removeItem(LS_PENDING);
    basket = null;
    updateBasketCount();
    toast('Logged out');
  }

  // ---------------- catalogue ----------------
  let packagesById = new Map();
  let byNumericId = new Map();
  let vipIds = new Set();
  const isVipPackage = (p) => vipIds.has(String(p.id));

  function isVipCategory(c) { return /vip|rank|member/i.test(c.name || '') || /vip/i.test(c.slug || ''); }

  function perksFrom(html) {
    const d = document.createElement('div');
    d.innerHTML = html || '';
    let lines = [...d.querySelectorAll('li')].map((li) => li.textContent.trim());
    if (!lines.length) {
      lines = (d.innerHTML.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d)>/gi, '\n'))
        .replace(/<[^>]+>/g, '').split('\n').map((s) => s.replace(/&nbsp;/g, ' ').trim()).filter(Boolean);
    }
    return lines.filter((l) => !/^\d+\s+days? of/i.test(l) && !/^everything in/i.test(l) && !/chat tag/i.test(l) && l.length < 90);
  }

  function priceNode(p) {
    const wrap = el('div', { class: 'price' }, el('span', { class: 'amt' }, money(p.total_price, p.currency)));
    if (p.discount && p.discount > 0) wrap.append(el('span', { class: 'was' }, money(p.base_price, p.currency)));
    return wrap;
  }

  function buyHandler(p) {
    return async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try { await addToBasket(p); } catch (e) { toast(e.message); }
      btn.disabled = false;
    };
  }

  function openPackage(p) {
    $('#pkgTitle').textContent = p.name;
    const img = $('#pkgImg');
    if (p.image) { img.src = p.image; img.alt = p.name; img.hidden = false; } else { img.hidden = true; }
    $('#pkgPrice').replaceChildren(priceNode(p));
    $('#pkgDesc').innerHTML = p.description || '';
    let qty = 1;
    const n = $('#pkgQtyN');
    const stepper = $('#pkgQty');
    stepper.hidden = !!p.disable_quantity || isVipPackage(p);
    const add = $('#pkgAdd');
    const paint = () => {
      n.textContent = qty;
      add.textContent = qty > 1 ? 'Add ' + qty + ' to basket - ' + money(p.total_price * qty, p.currency) : 'Add to basket';
      $('#pkgMinus').disabled = qty <= 1;
    };
    $('#pkgMinus').onclick = () => { qty = Math.max(1, qty - 1); paint(); };
    $('#pkgPlus').onclick = () => { qty = Math.min(99, qty + 1); paint(); };
    paint();
    add.onclick = async () => {
      add.disabled = true;
      try { await addToBasket(p, qty); $('#pkgDialog').close(); } catch (e) { toast(e.message); }
      add.disabled = false;
    };
    $('#pkgDialog').showModal();
  }

  function tierCard(p, best) {
    const perks = perksFrom(p.description).slice(0, 4);
    const days = (/(\d+)\s+days?/i.exec((p.description || '').replace(/<[^>]+>/g, ' ')) || [])[1];
    return el('article', { class: 'tier' + (best ? ' best' : '') },
      el('div', { class: 'tier-head' },
        el('div', { class: 'tier-name' }, el('strong', { style: 'color:' + tierColor(p.name) }, p.name), best ? el('span', { class: 'badge' }, 'BEST VALUE') : null),
        el('div', { class: 'tier-price' }, el('div', { class: 'amt', style: 'color:#f1f5f2' }, money(p.total_price, p.currency)), days ? el('div', { class: 'per' }, days + ' days') : null)),
      perks.length ? el('ul', { class: 'perks' }, perks.map((t) => el('li', {}, svg(ICON_CHECK), t))) : null,
      el('button', { class: 'more', type: 'button', onclick: () => openPackage(p) }, 'See all perks'),
      el('button', { class: 'btn btn-block ' + (best ? 'btn-green' : 'btn-teal'), type: 'button', onclick: buyHandler(p) }, 'Get ' + p.name));
  }
  function tierColor(name) {
    if (/legend/i.test(name)) return '#a6e36b';
    if (/vvip|\+/i.test(name)) return '#b98cf0';
    return '#41c4c3';
  }

  function productCard(p) {
    return el('article', { class: 'card' },
      el('button', { class: 'card-media', type: 'button', 'aria-label': 'Details for ' + p.name, onclick: () => openPackage(p) },
        p.image ? el('img', { src: p.image, alt: '', loading: 'lazy' }) : el('span', { class: 'amt' }, '?')),
      el('h3', {}, p.name),
      priceNode(p),
      el('button', { class: 'btn btn-teal btn-block', type: 'button', onclick: buyHandler(p) }, 'Buy'));
  }

  const CHIP_ICONS = {
    vip: '<path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/>',
    gift: '<rect x="3" y="8" width="18" height="13" rx="1"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1c0 0 6 2 6-1s-4-3-6 1"/>',
    blueprint: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    other: '<path d="M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7"/>',
  };
  const chipIcon = (c) => isVipCategory(c) ? CHIP_ICONS.vip : /gift/i.test(c.name) ? CHIP_ICONS.gift : /blueprint/i.test(c.name) ? CHIP_ICONS.blueprint : CHIP_ICONS.other;
  const slugOf = (c) => 'cat-' + (c.slug || c.id);

  function renderCatalog(categories) {
    const main = $('#catalog');
    const chips = $('#chips');
    main.replaceChildren(); chips.replaceChildren();
    packagesById = new Map(); byNumericId = new Map(); vipIds = new Set();
    const cats = categories.filter((c) => (c.packages || []).length).sort((a, b) => (a.order || 0) - (b.order || 0));
    // VIP first, the rest in Tebex order
    cats.sort((a, b) => (isVipCategory(b) ? 1 : 0) - (isVipCategory(a) ? 1 : 0));

    for (const c of cats) {
      const pkgs = [...c.packages].sort((a, b) => (a.order || 0) - (b.order || 0));
      pkgs.forEach((p) => { packagesById.set(String(p.ident || p.id), p); byNumericId.set(String(p.id), p); if (isVipCategory(c)) vipIds.add(String(p.id)); });
      chips.append(el('a', { class: 'chip', href: '#' + slugOf(c), 'data-target': slugOf(c) }, svg(chipIcon(c)), c.name));

      const sec = el('section', { class: 'section', id: slugOf(c) }, el('h2', {}, c.name));
      if (isVipCategory(c)) {
        sec.append(el('p', { class: 'sub' }, 'Support the server and get extra homes, bigger backpacks, kits and more.'));
        const top = Math.max(...pkgs.map((p) => p.total_price));
        sec.append(el('div', { class: 'tiers' }, pkgs.map((p) => tierCard(p, pkgs.length > 1 && p.total_price === top))));
      } else {
        const subtitle = /gift/i.test(c.name) ? 'Buy something for everyone on the server.' : 'Delivered straight to your inventory. Be on the server when you buy.';
        sec.append(el('p', { class: 'sub' }, subtitle));
        sec.append(el('div', { class: 'grid' }, pkgs.map(productCard)));
      }
      main.append(sec);
    }
    if (!cats.length) main.append(el('p', { class: 'loading' }, 'The store is being set up. Check back soon!'));
    watchChips();
  }

  function watchChips() {
    const chips = [...document.querySelectorAll('.chip')];
    if (!chips.length || !('IntersectionObserver' in window)) return;
    const setActive = (id) => chips.forEach((c) => {
      const on = c.dataset.target === id;
      c.classList.toggle('active', on);
      if (on) {
        // only slide the chip row sideways; never move the page itself
        const row = c.parentElement;
        const left = c.offsetLeft - row.offsetLeft - 16;
        if (left < row.scrollLeft || left + c.offsetWidth + 32 > row.scrollLeft + row.clientWidth) row.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
      }
    });
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis) setActive(vis.target.id);
    }, { rootMargin: '-150px 0px -55% 0px' });
    document.querySelectorAll('.section').forEach((s) => io.observe(s));
    setActive(chips[0].dataset.target);
  }

  // ---------------- start ----------------
  async function start() {
    $('#year').textContent = new Date().getFullYear();
    const setBarH = () => document.documentElement.style.setProperty('--topbar-h', $('.topbar').offsetHeight + 'px');
    setBarH(); addEventListener('resize', setBarH);
    $('#basketBtn').addEventListener('click', openBasket);
    $('#accountBtn').addEventListener('click', () => {
      if (basket && basket.username) { if (confirm('Log out of ' + basket.username + '?')) logout(); }
      else openLogin();
    });
    $('#checkoutBtn').addEventListener('click', () => {
      if (basket && basket.links && basket.links.checkout) location.href = basket.links.checkout;
    });
    document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

    if (!TOKEN || /PUT_/.test(TOKEN)) {
      $('#loading').textContent = 'Store setup is not finished yet (missing Tebex public token).';
      return;
    }

    const params = new URLSearchParams(location.search);
    if (params.has('auth') || params.has('done')) {
      // Replace this page with a plain store URL. A browser "reload as desktop site" re-requests the
      // first URL of the redirect chain (the Steam login), so the login return must not stay in history.
      sessionStorage.setItem('kimi_return', params.has('done') ? 'done' : 'auth');
      location.replace(SITE + location.hash);
      return;
    }
    const ret = sessionStorage.getItem('kimi_return');
    sessionStorage.removeItem('kimi_return');
    const returningFromLogin = ret === 'auth';
    const finished = ret === 'done';
    if (finished) {
      localStorage.removeItem(LS_BASKET);
      toast('Thank you! Your purchase will arrive in game shortly.', 7000);
    }

    try {
      const r = await api(acct('/categories?includePackages=1'));
      renderCatalog(r.data || []);
    } catch (e) {
      $('#catalog').replaceChildren(el('p', { class: 'loading' }, 'Could not load the store right now. Please refresh in a moment.'));
    }

    await loadBasket();
    updateBasketCount();

    if (returningFromLogin) {
      const raw = localStorage.getItem(LS_PENDING);
      localStorage.removeItem(LS_PENDING);
      if (basket && basket.username) {
        toast('Logged in as ' + basket.username);
        if (raw) {
          let pend; try { pend = JSON.parse(raw); } catch (e) { pend = { id: raw, qty: 1 }; }
          if (typeof pend !== 'object' || pend === null) pend = { id: String(raw), qty: 1 };
          try { await postPackage(basket.ident, pend.id, pend.qty || 1); } catch (e) { toast(e.message); }
          openBasket();
        }
      }
    }
  }

  start();
})();
