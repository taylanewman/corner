/*
 * Money add-on for Corner (version 1).
 * Lives in its own file and only loads when switched on (Settings & backup → Add-ons).
 * Its data is kept in its own section ("pm/addon-money"), separate from tasks and webs.
 * Everything here is plain arithmetic: no AI, nothing sent anywhere else.
 * Shows the math, not financial advice.
 */
(function () {
  'use strict';

  /* ---------------- data ---------------- */
  var API = null, D = null, loaded = false, dirty = false, saveT = null, refreshToday = function () {};
  var root = null, tab = 'month', step = 1, tip = null;

  function blank() {
    return { v: 1, setupDone: false, incomes: [], sources: [], side: [], goals: [], events: [], taxRate: 25, bills: [], debts: [], paid: {},
      style: 'snowball', extra: 0, cushion: { goal: 500, saved: 0 }, showOnToday: true, cars: [], gasPrice: '', catchup: {}, payOver: {} };
  }
  function norm(d) {
    var b = blank(); d = d && typeof d === 'object' ? d : {};
    Object.keys(b).forEach(function (k) { if (d[k] === undefined || d[k] === null) d[k] = b[k]; });
    ['incomes', 'sources', 'side', 'goals', 'events', 'bills', 'debts', 'cars'].forEach(function (k) { if (!Array.isArray(d[k])) d[k] = []; });
    d.debts.forEach(function (x) { if (!Array.isArray(x.promos)) x.promos = []; if (!Array.isArray(x.payments)) x.payments = []; });
    if (!d.catchup || typeof d.catchup !== 'object') d.catchup = {};
    if (!d.payOver || typeof d.payOver !== 'object') d.payOver = {};
    if (typeof d.paid !== 'object') d.paid = {};
    if (!d.cushion || typeof d.cushion !== 'object') d.cushion = b.cushion;
    /* earlier-this-year totals now live as payouts in the one payout list (original lines are kept, just marked) */
    Object.keys(d.catchup).forEach(function (yr) {
      var c = d.catchup[yr]; if (!c || typeof c !== 'object' || c.migrated) return;
      var items = Array.isArray(c.items) ? c.items : (num(c.earned) ? [{ label: 'Earlier income', amount: c.earned, rate: c.rate || '' }] : []);
      var made = [];
      items.forEach(function (it) {
        if (!num(it.amount)) return;
        var lbl = String(it.label || '').trim(), src = lbl ? d.sources.filter(function (q) { return String(q.name || '').trim().toLowerCase() === lbl.toLowerCase(); })[0] : null;
        var row = { id: uid(), date: yr + '-01-01', amount: it.amount, rate: it.rate || '', early: true, fromTotals: true };
        if (src) row.src = src.id; else row.from = lbl || 'Earlier income';
        made.push(row); d.side.push(row);
      });
      /* what was already set aside: tick payouts as moved while it covers them; anything left over still counts */
      var left = num(c.saved);
      made.forEach(function (row) {
        var r = String(row.rate).trim() !== '' ? num(row.rate) : (row.src ? (function (q) { return q && String(q.rate || '').trim() !== '' ? num(q.rate) : num(d.taxRate); })(d.sources.filter(function (q) { return q.id === row.src; })[0]) : num(d.taxRate));
        var slice = num(row.amount) * r / 100; if (left >= slice - 0.005) { row.moved = true; left -= slice; }
      });
      c.migrated = new Date().toISOString().slice(0, 10); c.leftover = Math.max(0, Math.round(left * 100) / 100);
      if (made.length || num(c.saved)) migratedNow = true;
    });
    return d;
  }
  var migratedNow = false;
  function uid() { return Math.random().toString(36).slice(2, 10); }
  var editsAt = 0, lastSent = '';
  function save() {
    if (!API || !API.editable) return;
    dirty = true; editsAt = Date.now(); clearTimeout(saveT);
    saveT = setTimeout(function () {
      saveT = null; var mark = editsAt; lastSent = JSON.stringify(D);
      API.save(D).then(function () { if (!saveT && editsAt === mark) dirty = false; }, function () { if (!saveT && editsAt === mark) dirty = false; API.toast('Couldn’t save your money changes. They’ll retry when you edit again.'); });
    }, 350);
  }
  function num(v) { var n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isFinite(n) ? n : 0; }

  /* ---------------- dates ---------------- */
  function today() { return API ? API.today() : new Date().toISOString().slice(0, 10); }
  function P(s) { var a = s.split('-'); return new Date(+a[0], +a[1] - 1, +a[2]); }
  function S(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function add(s, n) { var d = P(s); d.setDate(d.getDate() + n); return S(d); }
  function dim(y, m) { return new Date(y, m + 1, 0).getDate(); }
  function nice(s) { return P(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); }
  function short(s) { return P(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
  function monthName(y, m) { return new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }); }
  function money(n, cents) { var neg = n < 0; n = Math.abs(n); var s = '$' + n.toLocaleString(undefined, { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }); return neg ? '−' + s : s; }
  function m$(n) { return money(n, Math.round(n) !== n); }

  /* paydays for one income between from..to (inclusive) */
  /* one paycheck can be different (overtime, short check) without changing the usual amount */
  function payAmt(inc, s, amt) { var o = D.payOver[inc.id + '|' + s]; return { date: s, amount: o !== undefined && o !== '' ? num(o) : amt, usual: amt, changed: o !== undefined && o !== '', inc: inc }; }
  var payEdit = '';
  function paydays(inc, from, to) {
    var out = [], amt = num(inc.amount);
    if (!amt) return out;
    if (inc.freq === 'weekly' || inc.freq === 'biweekly') {
      if (!inc.anchor) return out;
      var stepD = inc.freq === 'weekly' ? 7 : 14, a = P(inc.anchor), f = P(from);
      var k = Math.floor((f - a) / 864e5 / stepD) - 1, d = new Date(a); d.setDate(a.getDate() + k * stepD);
      for (var i = 0; i < 400; i++) { var s = S(d); if (s > to) break; if (s >= from) out.push(payAmt(inc, s, amt)); d.setDate(d.getDate() + stepD); }
    } else {
      var days = inc.freq === 'semimonthly' ? [inc.day1 || 1, inc.day2 || 15] : [inc.day1 || 1];
      var y = P(from).getFullYear(), m = P(from).getMonth();
      for (var j = 0; j < 30; j++) {
        days.forEach(function (dd) { var s = S(new Date(y, m, Math.min(dd, dim(y, m)))); if (s >= from && s <= to) out.push(payAmt(inc, s, amt)); });
        m++; if (m > 11) { m = 0; y++; } if (S(new Date(y, m, 1)) > to) break;
      }
    }
    return out;
  }
  function allPaydays(from, to) {
    var by = {};
    D.incomes.forEach(function (inc) { paydays(inc, from, to).forEach(function (p) { (by[p.date] = by[p.date] || []).push(p); }); });
    return Object.keys(by).sort().map(function (d) { return { date: d, items: by[d], amount: by[d].reduce(function (a, p) { return a + p.amount; }, 0) }; });
  }
  /* bill + debt-minimum due dates between from..to */
  function dues(from, to) {
    var out = [], src = D.bills.map(function (b) { return { id: b.id, name: b.name || 'Bill', amount: num(b.amount), freq: b.freq || 'monthly', day: +b.day || 1, month: +b.month || 1, date: b.date, autopay: !!b.autopay, kind: 'bill', since: b.added || D.since || '' }; })
      .concat(D.debts.filter(function (d) { return (num(d.min) > 0 || promoNeed(d) > 0) && num(d.balance) > 0; }).map(function (d) { var pt = payThisMonth(d), keep = pt > num(d.min) + 0.005; return { id: 'd-' + d.id, name: (d.name || 'Debt') + (keep ? ' (to keep 0%)' : ' (minimum)'), amount: pt, freq: 'monthly', day: +d.day || 1, autopay: !!d.autopay, kind: 'debt', since: d.added || D.since || '' }; }));
    var y0 = P(from).getFullYear(), m0 = P(from).getMonth();
    src.forEach(function (b) {
      if (b.freq === 'once') { if (b.date && b.date >= from && b.date <= to) out.push(occ(b, b.date)); return; }
      var y = y0, m = m0;
      for (var j = 0; j < 30; j++) {
        if (b.freq === 'monthly' || (b.freq === 'yearly' && m === b.month - 1)) {
          var s = S(new Date(y, m, Math.min(b.day, dim(y, m)))); if (s >= from && s <= to) out.push(occ(b, s));
        }
        m++; if (m > 11) { m = 0; y++; } if (S(new Date(y, m, 1)) > to) break;
      }
    });
    var sinceOf = {}; src.forEach(function (b) { sinceOf[b.id] = b.since; });
    out.forEach(function (o) { o.before = !!(sinceOf[o.id] && o.date < sinceOf[o.id]); });
    return out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }
  /* past due dates from before you added a bill aren't shown as unpaid/late */
  /* a just-ticked debt payment stays on screen while it asks "lower the balance?" */
  function needsTick(o) { return (lowerAsk && lowerAsk.key === o.key) || (!o.paid && !o.autopay && !(o.before && o.date < today())); }
  function occ(b, date) { var key = b.id + ':' + date; return { key: key, id: b.id, name: b.name, amount: b.amount, date: date, autopay: b.autopay, kind: b.kind, paid: !!D.paid[key] }; }

  /* ---------------- debt plan: plain sorting + month-by-month math ---------------- */
  /* "no interest if paid in full by …" purchases (PayPal Credit, store cards). Only counts what's still unpaid and not past its date. */
  function ymOf(s) { return (s || '').slice(0, 7); }
  function ymNow() { return ymOf(today()); }
  function ymGap(ym, ymEnd) { var a = ym.split('-'), b = ymEnd.split('-'); return ((+b[0]) - (+a[0])) * 12 + ((+b[1]) - (+a[1])); }
  function livePromos(d, ym) { ym = ym || ymNow(); return (d.promos || []).filter(function (q) { return num(q.amount) > 0 && q.by && ymOf(q.by) >= ym; }); }
  function promoTotal(d, ym) { return livePromos(d, ym).reduce(function (a, q) { return a + num(q.amount); }, 0); }
  function promoNeed(d, ym) { ym = ym || ymNow(); return livePromos(d, ym).reduce(function (a, q) { return a + num(q.amount) / (ymGap(ym, ymOf(q.by)) + 1); }, 0); }
  function payThisMonth(d) { return Math.min(num(d.balance), Math.max(num(d.min), Math.ceil(promoNeed(d) * 100) / 100)); }
  /* IRS debts: interest (set by the IRS every 3 months, compounded daily) + a monthly late-payment penalty that stops at 25% of the original tax */
  var IRS_RATE = 8;   /* underpayment rate for Jan 1 – Mar 31, 2027 (IR-2026-144) */
  function isIrs(d) { return d && d.kind === 'irs'; }
  function irsRate(d) { return String(d.irsRate == null ? '' : d.irsRate).trim() !== '' ? num(d.irsRate) : IRS_RATE; }
  function irsPen(d) { return d.irsPen ? num(d.irsPen) : 0.25; }
  function irsPenLeft(d) { var base = num(d.irsBase) || num(d.balance); return Math.max(0, base * 0.25 - num(d.irsPenSoFar)); }
  function aprOf(d) { return isIrs(d) ? irsRate(d) + (irsPenLeft(d) > 0.005 ? irsPen(d) * 12 : 0) : num(d.apr); }
  function irsMonth(d) { var b = num(d.balance); return { int: b * irsRate(d) / 1200, pen: Math.min(b * irsPen(d) / 100, irsPenLeft(d)) }; }
  function looksIrs(d) { return !d.kind && /\b(irs|tax(es)?)\b/i.test(d.name || ''); }
  function effApr(d) { return num(d.balance) - promoTotal(d) <= 0.01 && promoTotal(d) > 0 ? 0 : aprOf(d); }
  /* gas: miles you drive ÷ miles per gallon × price per gallon */
  function carMonthlyMiles(c) { var m = num(c.miles); return c.per === 'day' ? m * 365 / 12 : c.per === 'month' ? m : m * 52 / 12; }
  function gasMonthly() { var pr = num(D.gasPrice); if (!pr) return 0; return D.cars.reduce(function (a, c) { var mpg = num(c.mpg); return a + (mpg ? carMonthlyMiles(c) / mpg * pr : 0); }, 0); }
  /* minimums of debts you've paid off: by default they keep going toward the next debt (the snowball) */
  function freedDebts() { return D.debts.filter(function (d) { return num(d.balance) <= 0 && d.paidOff && num(d.min) > 0; }); }
  function freedAmt() { return D.rollover === false ? 0 : freedDebts().reduce(function (a, d) { return a + num(d.min); }, 0); }
  function liveDebts() { return D.debts.filter(function (d) { return num(d.balance) > 0; }); }
  function order(style) {
    return liveDebts().slice().sort(function (a, b) {
      return style === 'avalanche' ? (effApr(b) - effApr(a)) || (num(a.balance) - num(b.balance)) : (num(a.balance) - num(b.balance)) || (effApr(b) - effApr(a));
    });
  }
  /* the order debts will actually be gone (by payoff date), same list everywhere */
  function payoffOrder(style, sim) {
    sim = sim || simulate(style);
    return order(style).map(function (d, ix) { return { d: d, ix: ix, when: sim.done[d.id] || '9999-99' }; }).sort(function (x, y) { return x.when < y.when ? -1 : x.when > y.when ? 1 : x.ix - y.ix; }).map(function (x) { return x.d; });
  }
  function simulate(style) {
    var ds = order(style).map(function (d) { return { id: d.id, name: d.name, bal: num(d.balance), r: (isIrs(d) ? irsRate(d) : num(d.apr)) / 1200, pen: isIrs(d) ? irsPen(d) / 100 : 0, penLeft: isIrs(d) ? irsPenLeft(d) : 0, min: num(d.min), promo: d.promoEnd || '', fee: num(d.fee), feeMonth: d.feeMonth ? +d.feeMonth : 0,
      promos: (d.promos || []).filter(function (q) { return num(q.amount) > 0 && q.by; }).map(function (q) { return { amt: num(q.amount), by: ymOf(q.by) }; }) }; });
    if (!ds.length) return { months: 0, interest: 0, done: {}, stuck: false };
    var budget = ds.reduce(function (a, d) { return a + d.min; }, 0) + num(D.extra) + freedAmt();
    var t = P(today()), y = t.getFullYear(), m = t.getMonth(), interest = 0, done = {}, n = 0, lost = {}, lastYm = '';
    while (n < 600 && ds.some(function (d) { return d.bal > 0.005; })) {
      var ym = y + '-' + ('0' + (m + 1)).slice(-2); lastYm = ym; n++;
      ds.forEach(function (d) {
        if (d.bal <= 0.005) return;
        d.promos.forEach(function (q) { if (q.amt > 0.005 && q.by < ym) { lost[d.id] = 1; q.amt = 0; } });   /* missed the date: it's ordinary balance now */
        var protectedAmt = d.promos.reduce(function (a, q) { return a + q.amt; }, 0);
        var rate = (d.promo && ym <= d.promo.slice(0, 7)) ? 0 : d.r, i = Math.max(0, d.bal - protectedAmt) * rate; if (n > 1) { d.bal += i; interest += i; }
        if (d.pen && n > 1 && d.penLeft > 0.005) { var pn = Math.min(d.bal * d.pen, d.penLeft); d.bal += pn; d.penLeft -= pn; interest += pn; }
        if (d.fee && d.feeMonth === m + 1 && n > 1) d.bal += d.fee;
      });
      var need = ds.map(function (d) { if (d.bal <= 0.005) return 0; var req = d.promos.reduce(function (a, q) { return a + (q.amt > 0.005 ? q.amt / (ymGap(ym, q.by) + 1) : 0); }, 0); return Math.min(d.bal, Math.max(d.min, req)); });
      var left = Math.max(budget, need.reduce(function (a, v) { return a + v; }, 0));
      var payDebt = function (d, p) { d.bal -= p; left -= p; var r = p; d.promos.slice().sort(function (a, b) { return a.by < b.by ? -1 : 1; }).forEach(function (q) { var x = Math.min(q.amt, r); q.amt -= x; r -= x; }); };
      ds.forEach(function (d, ix) { if (d.bal <= 0.005) return; payDebt(d, Math.min(need[ix], d.bal)); });
      for (var i = 0; i < ds.length && left > 0.005; i++) { var d = ds[i]; if (d.bal <= 0.005) continue; payDebt(d, Math.min(left, d.bal)); }
      ds.forEach(function (d) { if (d.bal <= 0.005 && !done[d.id]) done[d.id] = ym; });
      m++; if (m > 11) { m = 0; y++; }
    }
    return { months: n, interest: interest, done: done, stuck: n >= 600, end: lastYm, lost: lost };
  }
  function ymNice(ym) { if (!ym) return ''; if (ym === ymNow()) return 'this month'; var a = ym.split('-'); return new Date(+a[0], +a[1] - 1, 1).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }); }
  function spanWords(n) { var y = Math.floor(n / 12), m = n % 12; return (y ? y + ' yr' + (y > 1 ? 's' : '') : '') + (y && m ? ' ' : '') + (m ? m + ' mo' : '') || 'this month'; }

  /* ---------------- taxes on side income ---------------- */
  /* each payout can have its own %, else its client's %, else the main % */
  function rateOf(x) { if (String(x.rate || '').trim() !== '') return num(x.rate); var s0 = D.sources.filter(function (q) { return q.id === x.src; })[0]; if (s0 && String(s0.rate || '').trim() !== '') return num(s0.rate); return num(D.taxRate); }
  /* income from before the app, as a list (each with its own %), plus what was already put aside */
  function cuRec(yr) { var c = D.catchup[yr] = D.catchup[yr] || {}; if (!Array.isArray(c.items)) { c.items = []; if (num(c.earned)) c.items.push({ id: uid(), label: 'Earlier income', amount: c.earned, rate: c.rate || '' }); delete c.earned; delete c.rate; } return c; }
  function cuRate(it) { return String(it.rate || '').trim() !== '' ? num(it.rate) : num(D.taxRate); }
  function catchupOf(yr) { var c = D.catchup[yr] || {}; if (c.migrated) return { earned: 0, should: 0, saved: num(c.leftover), items: [] }; var items = Array.isArray(c.items) ? c.items : (num(c.earned) ? [{ amount: c.earned, rate: c.rate }] : []);
    return { earned: items.reduce(function (a, it) { return a + num(it.amount); }, 0), should: items.reduce(function (a, it) { return a + num(it.amount) * cuRate(it) / 100; }, 0), saved: num(c.saved), items: items }; }
  function taxYear(yr) {
    var rows = D.side.filter(function (x) { return (x.date || '').slice(0, 4) === String(yr); }), cu = catchupOf(yr);
    var earned = rows.reduce(function (a, x) { return a + num(x.amount); }, 0) + cu.earned;
    var should = rows.reduce(function (a, x) { return a + num(x.amount) * rateOf(x) / 100; }, 0) + cu.should;
    var moved = rows.reduce(function (a, x) { return a + (x.moved ? num(x.amount) * rateOf(x) / 100 : 0); }, 0) + Math.min(cu.saved, cu.should || cu.saved);
    return { rows: rows, earned: earned, should: should, moved: moved, cu: cu };
  }

  /* ---------------- this month ---------------- */
  function monthSummary() {
    var t = P(today()), y = t.getFullYear(), m = t.getMonth(), from = S(new Date(y, m, 1)), to = S(new Date(y, m, dim(y, m)));
    var pays = allPaydays(from, to), payIn = pays.reduce(function (a, p) { return a + p.amount; }, 0);
    var side = D.side.filter(function (x) { return x.date >= from && x.date <= to; }), sideIn = side.reduce(function (a, x) { return a + num(x.amount); }, 0);
    var tax = sideIn * num(D.taxRate) / 100;
    var ds = dues(from, to), bills = ds.filter(function (o) { return o.kind === 'bill'; }).reduce(function (a, o) { return a + o.amount; }, 0);
    var mins = ds.filter(function (o) { return o.kind === 'debt'; }).reduce(function (a, o) { return a + o.amount; }, 0);
    var gas = gasMonthly(); bills += gas;
    return { y: y, m: m, payIn: payIn, sideIn: sideIn, tax: tax, bills: bills, gas: gas, mins: mins, left: payIn + sideIn - tax - bills - mins, pays: pays };
  }

  /* ---------------- drawing ---------------- */
  var esc = function (s) { return API ? API.esc(s) : String(s); };
  var RO = function () { return API && !API.editable ? ' disabled' : ''; };
  var TIPS = {
    apr: 'Interest % (also called APR) is what the card or loan charges you per year for the money you still owe. Higher % = it grows faster.',
    irs: 'The IRS adds two things to unpaid tax: interest (set every 3 months; 8% a year for Jan–Mar 2027, compounded daily) and a late-payment penalty each month: 0.25% while you’re on a payment plan and filed on time, otherwise 0.5% (1% after a notice of intent to levy). The penalty stops once it reaches 25% of the unpaid tax; interest keeps going until it’s paid. These are estimates: your IRS notices and online account show the exact amounts.',
    min: 'The smallest payment the lender accepts each month. Paying only this keeps you in good standing, but the debt shrinks slowly.',
    snowball: 'Quick wins: pay off the smallest balance first. Each payoff frees up money for the next one, which keeps you motivated.',
    avalanche: 'Save most: pay off the highest interest % first. It costs less overall, but the first win can take longer.',
    extra: 'Anything above your minimums that you can put toward debt each month. The app sends all of it to your focus debt.',
    promo: 'If the WHOLE card has 0% interest until a certain date, put it here. The plan treats it as 0% until then.',
    promos: 'For deals like PayPal Credit’s “no interest if paid in full in 6 months”: add each purchase and its pay-by date. The plan spreads it into monthly payments so it’s paid off in time, and doesn’t count interest on it meanwhile.',
    fee: 'Some cards charge a yearly fee. Add it and pick the month it’s charged, and the plan will include it.',
    taxrate: 'A common rule of thumb for side/contract income is to set aside about 25–30%. Self-employment tax alone is about 15%, plus income tax. A tax professional can tell you the right % for you.',
    cushion: 'A small savings buffer for surprises (car repair, a slow month) so you don’t have to use a card. Many people start with $500, then build up.',
    left: 'What you get this month minus bills, debt minimums and taxes set aside. This is money you can choose a job for.'
  };
  function i(k) { return '<button type="button" class="mny-i" data-tip="' + k + '" aria-label="What does this mean?">ⓘ</button>'; }
  function tipBox() { return tip ? '<div class="mny-tip">' + esc(TIPS[tip] || '') + ' <button type="button" class="mny-x" data-tip="">Got it</button></div>' : ''; }

  function draw() {
    if (!root) return;
    if (!loaded) { root.innerHTML = '<div class="mny"><div class="mny-card">Loading your money…</div></div>'; return; }
    var h = '<div class="mny">';
    if (!D.setupDone) h += setupView();
    else {
      h += '<div class="mny-tabs" role="tablist">' + [['month', 'This month'], ['income', 'Income'], ['bills', 'Bills & paydays'], ['debts', 'Debts'], ['savings', 'Savings'], ['taxes', '1099 Tax %'], ['more', 'Settings']].map(function (t) {
        return '<button type="button" class="' + (tab === t[0] ? 'on' : '') + '" data-tab="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div>';
      h += tipBox();
      h += ({ month: monthView, income: incomeView, bills: billsView, debts: debtsView, savings: savingsView, taxes: taxesView, more: moreView }[tab] || monthView)();
    }
    h += '<div class="mny-note">Shows the math, not financial advice. Your money info stays in its own private section.</div></div>';
    var y = window.scrollY, c = document.getElementById('content'), cy = c ? c.scrollTop : 0;
    var act = document.activeElement, actK = act && root.contains(act) ? act.getAttribute('data-k') : null, actId = actK ? act.getAttribute('data-id') : null;
    var selS = null, selE = null; try { if (actK && act.selectionStart != null) { selS = act.selectionStart; selE = act.selectionEnd; } } catch (_) {}
    root.innerHTML = h; setTimeout(function () { rollIn(); }, 0);
    if (c) c.scrollTop = cy; window.scrollTo(0, y);
    if (actK) { var back = [].filter.call(root.querySelectorAll('[data-k]'), function (x) { return x.getAttribute('data-k') === actK && x.getAttribute('data-id') === actId; })[0];
      if (back) try { back.focus(); if (selS != null && back.setSelectionRange) back.setSelectionRange(selS, selE); } catch (_) {} }
  }

  /* dates as Month / Day / Year dropdowns: works the same on every phone and computer */
  var MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (m) { return new Date(2000, m - 1, 1).toLocaleDateString(undefined, { month: 'short' }); });
  function dsel(k, id, val, y0, y1) {
    var v = /^\d{4}-\d{2}-\d{2}$/.test(val || '') ? val.split('-') : ['', '', ''], cy = P(today()).getFullYear(), ys = [];
    for (var y = cy + y0; y <= cy + y1; y++) ys.push(y);
    if (v[0] && ys.indexOf(+v[0]) < 0) ys.push(+v[0]);
    ys.sort();
    var dis = RO();
    return '<span class="mny-dsel" data-dk="' + k + '" data-id="' + esc(id) + '">' +
      '<select data-part="m" aria-label="Month"' + dis + '><option value="">Month</option>' + MONTHS.map(function (n, ix) { return '<option value="' + (ix + 1) + '"' + (+v[1] === ix + 1 ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select>' +
      '<select data-part="d" aria-label="Day"' + dis + '><option value="">Day</option>' + Array.apply(null, Array(31)).map(function (_, ix) { return '<option value="' + (ix + 1) + '"' + (+v[2] === ix + 1 ? ' selected' : '') + '>' + (ix + 1) + '</option>'; }).join('') + '</select>' +
      '<select data-part="y" aria-label="Year"' + dis + '><option value="">Year</option>' + ys.map(function (y) { return '<option value="' + y + '"' + (+v[0] === y ? ' selected' : '') + '>' + y + '</option>'; }).join('') + '</select>' +
      (val && k === 'debt.promoEnd' && API && API.editable ? '<button type="button" class="mny-dclr" title="Clear" data-dclr="' + k + '" data-id="' + esc(id) + '" aria-label="Clear date">✕</button>' : '') + '</span>';
  }
  function dselValue(wrap) {
    var g = function (p) { var e = wrap.querySelector('[data-part="' + p + '"]'); return e ? +e.value : 0; }, m = g('m'), d = g('d'), y = g('y');
    if (!m || !d || !y) return null;
    d = Math.min(d, dim(y, m - 1));
    return y + '-' + ('0' + m).slice(-2) + '-' + ('0' + d).slice(-2);
  }
  /* --- row editors (spreadsheet-style, saves as you type) --- */
  function incomeRows() {
    return '<div class="mny-rows">' + (D.incomes.length ? D.incomes.map(function (x) {
      return '<div class="mny-row inc"><input data-k="inc.who" data-id="' + x.id + '" placeholder="Whose? e.g. My paycheck" value="' + esc(x.who || '') + '"' + RO() + '>' +
        '<span class="mny-cur"><input data-k="inc.amount" data-id="' + x.id + '" inputmode="decimal" placeholder="Take-home $" value="' + esc(x.amount || '') + '"' + RO() + '></span>' +
        '<select data-k="inc.freq" data-id="' + x.id + '"' + RO() + '>' + [['biweekly', 'Every 2 weeks'], ['weekly', 'Every week'], ['semimonthly', 'Twice a month'], ['monthly', 'Once a month']].map(function (o) { return '<option value="' + o[0] + '"' + ((x.freq || 'biweekly') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
        ((x.freq === 'semimonthly' || x.freq === 'monthly') ?
          '<label class="mny-sm">On day <input data-k="inc.day1" data-id="' + x.id + '" inputmode="numeric" value="' + esc(x.day1 || 1) + '"' + RO() + '>' + (x.freq === 'semimonthly' ? ' &amp; <input data-k="inc.day2" data-id="' + x.id + '" inputmode="numeric" value="' + esc(x.day2 || 15) + '"' + RO() + '>' : '') + '</label>' :
          '<label class="mny-sm">A payday: ' + dsel('inc.anchor', x.id, x.anchor || '', -1, 1) + '</label>') +
        (API.editable ? '<button type="button" class="mny-del" data-del="incomes" data-id="' + x.id + '" aria-label="Remove">✕</button>' : '') + '</div>';
    }).join('') : '<div class="mny-empty">No paychecks yet.</div>') +
      (API.editable ? '<button type="button" class="mny-add" data-addrow="incomes">+ Add a paycheck</button>' : '') + '</div>';
  }
  function billRows() {
    return '<div class="mny-rows">' + (D.bills.length ? D.bills.map(function (x) {
      var f = x.freq || 'monthly';
      return '<div class="mny-row bill" data-row="' + x.id + '"><input data-k="bill.name" data-id="' + x.id + '" placeholder="Bill, e.g. Rent, Phone, Netflix" value="' + esc(x.name || '') + '"' + RO() + '>' +
        '<span class="mny-cur"><input data-k="bill.amount" data-id="' + x.id + '" inputmode="decimal" placeholder="Amount" value="' + esc(x.amount || '') + '"' + RO() + '></span>' +
        '<select data-k="bill.freq" data-id="' + x.id + '"' + RO() + '>' + [['monthly', 'Every month'], ['yearly', 'Once a year'], ['once', 'Just once']].map(function (o) { return '<option value="' + o[0] + '"' + (f === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
        (f === 'once' ? '<label class="mny-sm">Due ' + dsel('bill.date', x.id, x.date || '', 0, 3) + '</label>' :
          '<label class="mny-sm">Due day <input data-k="bill.day" data-id="' + x.id + '" inputmode="numeric" placeholder="1–31" value="' + esc(x.day || '') + '"' + RO() + '>' +
          (f === 'yearly' ? ' of <select data-k="bill.month" data-id="' + x.id + '"' + RO() + '>' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (mm) { return '<option value="' + mm + '"' + ((+x.month || 1) === mm ? ' selected' : '') + '>' + new Date(2000, mm - 1, 1).toLocaleDateString(undefined, { month: 'short' }) + '</option>'; }).join('') + '</select>' : '') + '</label>') +
        '<label class="mny-chk"><input type="checkbox" data-k="bill.autopay" data-id="' + x.id + '"' + (x.autopay ? ' checked' : '') + RO() + '> Autopay</label>' +
        (API.editable ? '<button type="button" class="mny-del" data-del="bills" data-id="' + x.id + '" aria-label="Remove">✕</button>' : '') + '</div>';
    }).join('') : '<div class="mny-empty">No bills yet.</div>') +
      (API.editable ? '<button type="button" class="mny-add" data-addrow="bills">+ Add a bill</button>' : '') + '</div>';
  }
  function debtPayRow(x) {
    var ps = (x.payments || []).slice(-4).reverse();
    return '<div class="mny-row mny-paidrow">' + (num(x.balance) <= 0 && x.paidOff ? '<span class="mny-won">🎉 Paid off ' + short(x.paidOff) + '</span>' :
      (API.editable ? '<span class="mny-cur"><input class="mny-payin" data-for="' + x.id + '" inputmode="decimal" placeholder="' + esc(String(num(x.min) || '')) + '"></span><button type="button" class="btn sm" data-debtpay="' + x.id + '">Paid</button>' : '')) +
      (ps.length ? '<span class="mny-glog">' + ps.map(function (p) { return '<span class="mny-glogi pos">−' + money(num(p.a)) + ' <em>' + short(p.d) + '</em>' + (API.editable ? '<button type="button" data-unpay="' + x.id + '|' + p.id + '" title="Undo this payment" aria-label="Undo">✕</button>' : '') + '</span>'; }).join('') + '</span>' : '') + '</div>';
  }
  function irsBox(x) {
    var mo = irsMonth(x), capHit = irsPenLeft(x) <= 0.005;
    return '<div class="mny-irs"><div class="mny-row">' +
      '<label class="mny-sm">Late-payment penalty <select data-k="debt.irsPen" data-id="' + x.id + '"' + RO() + '>' +
        [['0.25', '0.25% a month (payment plan)'], ['0.5', '0.5% a month (no plan)'], ['1', '1% a month (after a levy notice)']].map(function (o) { return '<option value="' + o[0] + '"' + (String(irsPen(x)) === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
      '<label class="mny-sm">Original tax owed <span class="mny-cur"><input data-k="debt.irsBase" data-id="' + x.id + '" inputmode="decimal" placeholder="' + esc(String(num(x.balance) || '')) + '" value="' + esc(x.irsBase || '') + '"' + RO() + '></span></label>' +
      '<label class="mny-sm">Penalty charged so far <span class="mny-cur"><input data-k="debt.irsPenSoFar" data-id="' + x.id + '" inputmode="decimal" placeholder="0" value="' + esc(x.irsPenSoFar || '') + '"' + RO() + '></span></label></div>' +
      '<div class="mny-irsnote">≈ <b>' + m$(Math.round((mo.int + mo.pen) * 100) / 100) + '</b> added this month: ' + m$(Math.round(mo.int * 100) / 100) + ' interest' + (capHit ? ' (the late-payment penalty has hit its 25% limit, so only interest now)' : ' + ' + m$(Math.round(mo.pen * 100) / 100) + ' late penalty') +
      ' · works out to about <b>' + (Math.round(aprOf(x) * 10) / 10) + '%</b> a year. ' + (capHit ? '' : 'The penalty stops at 25% of the original tax (' + m$(Math.round((num(x.irsBase) || num(x.balance)) * 25) / 100) + '). ') + 'Estimates: your IRS online account shows the exact amounts.</div></div>';
  }
  function debtRows(detail) {
    var pos = {}; payoffOrder(D.style).forEach(function (d, ix) { pos[d.id] = ix; });
    var rank = function (x) { return fresh[x.id] ? 200000 + fresh[x.id] : pos[x.id] != null ? pos[x.id] : (num(x.balance) <= 0 && x.paidOff ? 100000 : 50000); };
    var sorted = D.debts.map(function (x, i) { return { x: x, i: i }; }).sort(function (a, b) { return (rank(a.x) - rank(b.x)) || (a.i - b.i); }).map(function (o) { return o.x; });
    return '<div class="mny-rows">' + (D.debts.length ? sorted.map(function (x) {
      return '<div class="mny-debt" data-row="' + x.id + '"><div class="mny-row debt"><input data-k="debt.name" data-id="' + x.id + '" placeholder="e.g. Visa, Car loan, IRS 2025" value="' + esc(x.name || '') + '"' + RO() + '>' +
        '<label class="mny-sm">Owe <span class="mny-cur"><input data-k="debt.balance" data-id="' + x.id + '" inputmode="decimal" value="' + esc(x.balance || '') + '"' + RO() + '></span></label>' +
        (isIrs(x) ? '<label class="mny-sm">IRS interest % ' + i('irs') + '<input data-k="debt.irsRate" data-id="' + x.id + '" inputmode="decimal" placeholder="' + IRS_RATE + '" value="' + esc(x.irsRate == null ? '' : x.irsRate) + '"' + RO() + '></label>'
          : '<label class="mny-sm">Interest % ' + i('apr') + '<input data-k="debt.apr" data-id="' + x.id + '" inputmode="decimal" placeholder="e.g. 24.9" value="' + esc(x.apr || '') + '"' + RO() + '></label>') +
        '<label class="mny-sm">Minimum ' + i('min') + '<span class="mny-cur"><input data-k="debt.min" data-id="' + x.id + '" inputmode="decimal" value="' + esc(x.min || '') + '"' + RO() + '></span></label>' +
        '<label class="mny-sm">Due day <input data-k="debt.day" data-id="' + x.id + '" inputmode="numeric" placeholder="1–31" value="' + esc(x.day || '') + '"' + RO() + '></label>' +
        (API.editable ? '<button type="button" class="mny-del" data-del="debts" data-id="' + x.id + '" aria-label="Remove">✕</button>' : '') + '</div>' +
        (detail && looksIrs(x) && API.editable ? '<div class="mny-irsask">Looks like an IRS debt. Use IRS math (interest + late-payment penalty)? <button type="button" class="mny-add soft" data-irs="' + x.id + '">Yes, it’s IRS</button><button type="button" class="mny-link-btn" data-irsno="' + x.id + '">No</button></div>' : '') +
        (detail && isIrs(x) ? irsBox(x) : '') +
        (detail ? debtPayRow(x) : '') +
        (detail ? '<details class="mny-more"' + (x.promoEnd || x.fee || x.notes || (x.promos || []).length ? ' open' : '') + '><summary>Extras: kind of debt, 0% deals, yearly fee, notes</summary><div class="mny-row">' +
          '<label class="mny-sm">Kind <select data-k="debt.kind" data-id="' + x.id + '"' + RO() + '>' + [['', '—'], ['card', 'Credit card'], ['loan', 'Loan'], ['irs', 'IRS tax debt'], ['other', 'Other']].map(function (o) { return '<option value="' + o[0] + '"' + ((x.kind || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
          '<label class="mny-sm">0% until ' + i('promo') + '' + dsel('debt.promoEnd', x.id, x.promoEnd || '', 0, 6) + '</label>' +
          '<label class="mny-sm">Yearly fee ' + i('fee') + '<span class="mny-cur"><input data-k="debt.fee" data-id="' + x.id + '" inputmode="decimal" value="' + esc(x.fee || '') + '"' + RO() + '></span> in <select data-k="debt.feeMonth" data-id="' + x.id + '"' + RO() + '><option value="">—</option>' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (mm) { return '<option value="' + mm + '"' + ((+x.feeMonth) === mm ? ' selected' : '') + '>' + new Date(2000, mm - 1, 1).toLocaleDateString(undefined, { month: 'short' }) + '</option>'; }).join('') + '</select></label>' +
          '</div><div class="mny-promos"><div class="mny-sm"><b>“No interest if paid in full by…” purchases</b> ' + i('promos') + '</div>' + (x.promos || []).map(function (q) {
            return '<div class="mny-row"><label class="mny-sm">Amount <span class="mny-cur"><input data-k="dp.amount" data-id="' + x.id + '|' + q.id + '" inputmode="decimal" value="' + esc(q.amount || '') + '"' + RO() + '></span></label><label class="mny-sm">Pay in full by ' + dsel('dp.by', x.id + '|' + q.id, q.by || '', 0, 3) + '</label>' + (API.editable ? '<button type="button" class="mny-del" data-delpromo="' + x.id + '|' + q.id + '" aria-label="Remove">✕</button>' : '') + '</div>';
          }).join('') + (API.editable ? '<button type="button" class="mny-add soft" data-addpromo="' + x.id + '">+ Add a 0% purchase</button>' : '') + '</div><div class="mny-row">' +
          '<label class="mny-chk"><input type="checkbox" data-k="debt.autopay" data-id="' + x.id + '"' + (x.autopay ? ' checked' : '') + RO() + '> Autopay</label>' +
          '<input class="mny-notes" data-k="debt.notes" data-id="' + x.id + '" placeholder="Notes" value="' + esc(x.notes || '') + '"' + RO() + '></div></details>' : '') + '</div>';
    }).join('') : '<div class="mny-empty">No debts. 🎉</div>') +
      (API.editable ? '<button type="button" class="mny-add" data-addrow="debts">+ Add a debt</button>' : '') + '</div>';
  }

  /* --- Start here --- */
  function setupView() {
    var steps = [
      ['When do you get paid?', 'Add each paycheck that comes in on a schedule: yours, your partner’s, any regular job. Use take-home pay (after tax). Side or contract pay that comes at random times goes on the Income page later.', incomeRows],
      ['What bills do you have?', 'Rent, phone, insurance, utilities, subscriptions: anything you pay regularly. You don’t need to be perfect; you can add more anytime. Card and loan payments go in the next step.', billRows],
      ['What do you owe?', 'Credit cards, loans, car, student loans, money owed to the IRS. If you don’t know the interest %, check the statement or app, or leave it blank for now.', function () { return debtRows(false); }]
    ];
    var s = steps[step - 1];
    return '<div class="mny-hero"><b>💰 Let’s set up your money</b><p>Three quick steps. You can skip any of them and fill it in later.</p></div>' +
      tipBox() +
      '<div class="mny-card"><div class="mny-step">Step ' + step + ' of 3</div><h3>' + s[0] + '</h3><p class="mny-p">' + s[1] + '</p>' + s[2]() +
      '<div class="mny-nav">' + (step > 1 ? '<button type="button" class="btn ghost" data-step="' + (step - 1) + '">← Back</button>' : '<span></span>') +
      '<span class="grow"></span><button type="button" class="btn ghost" data-step="' + (step < 3 ? step + 1 : 'done') + '">Skip</button>' +
      '<button type="button" class="btn primary" data-step="' + (step < 3 ? step + 1 : 'done') + '">' + (step < 3 ? 'Next →' : 'Finish 🎉') + '</button></div></div>';
  }

  /* --- This month --- */
  function monthView() {
    var s = monthSummary(), total = Math.max(1, s.payIn + s.sideIn);
    var seg = function (v, cls) { return v > 0 ? '<span class="' + cls + '" style="width:' + Math.min(100, v / total * 100).toFixed(1) + '%"></span>' : ''; };
    var ord = order(D.style), focus = ord[0], c = D.cushion, need = Math.max(0, num(c.goal) - num(c.saved));
    var ideas = [];
    if (s.left > 0 && need > 0) ideas.push('Put <b>' + money(Math.min(need, Math.max(25, Math.round(s.left * 0.25 / 5) * 5))) + '</b> toward your cushion (now ' + money(num(c.saved)) + ' of ' + money(num(c.goal)) + ')');
    var g0 = D.goals.filter(function (g) { return num(g.saved) < num(g.target); })[0];
    if (s.left > 0 && g0 && !need) ideas.push('Add to <b>' + esc(g0.name || 'your savings goal') + '</b> (' + money(num(g0.saved)) + ' of ' + money(num(g0.target)) + ')');
    if (s.left > 0 && focus) ideas.push('Pay extra on <b>' + esc(focus.name || 'your focus debt') + '</b> (your focus debt)');
    var t = today(), nexts = dues(add(t, -5), add(t, 31)).filter(needsTick).slice(0, 4);
    return winCards() + '<div class="mny-card"><h3>' + esc(monthName(s.y, s.m)) + '</h3>' +
      (s.payIn + s.sideIn === 0 ? '<p class="mny-p">Add your paychecks in <a href="#" class="mny-link" data-tab="bills">Bills &amp; paydays</a> to see your month.</p>' : '') +
      '<div class="mny-sum">' +
        '<div><span>You’ll get</span><b>' + money(s.payIn + s.sideIn) + '</b></div>' +
        (s.sideIn ? '<div class="sub"><span>· incl. side income</span><b>' + money(s.sideIn) + '</b></div>' : '') +
        '<div><span>Bills</span><b>−' + money(s.bills) + '</b></div>' +
        (s.gas ? '<div class="sub"><span>· incl. gas (estimate)</span><b>' + money(s.gas) + '</b></div>' : '') +
        '<div><span>Debt minimums</span><b>−' + money(s.mins) + '</b></div>' +
        (s.tax ? '<div><span>Set aside for taxes</span><b>−' + money(s.tax) + '</b></div>' : '') +
        '<div class="tot"><span>Left over ' + i('left') + '</span><b class="' + (s.left < 0 ? 'neg' : 'pos') + '">' + money(s.left) + (s.left > 0 ? ' 🎉' : '') + '</b></div>' +
      '</div>' +
      '<div class="mny-bar">' + seg(s.bills, 'b1') + seg(s.mins, 'b2') + seg(s.tax, 'b3') + seg(Math.max(0, s.left), 'b4') + '</div>' +
      '<div class="mny-legend"><i class="b1"></i>Bills <i class="b2"></i>Debt <i class="b3"></i>Taxes <i class="b4"></i>Left over</div>' +
      (s.left < 0 ? '<p class="mny-warn">This month’s bills are more than what’s coming in. Check the Bills page: maybe something can move, or be paid from the next paycheck.</p>' : '') +
      (ideas.length ? '<div class="mny-ideas"><b>💡 Ideas for what’s left</b><ul>' + ideas.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul></div>' : '') +
      '</div>' +
      '<div class="mny-two">' +
        '<div class="mny-card"><h3>Coming up</h3>' + (nexts.length ? nexts.map(dueRow).join('') : '<p class="mny-p">Nothing to pay by hand in the next month.</p>') + '</div>' +
        '<div class="mny-card"><h3>🛟 Cushion ' + i('cushion') + '</h3>' + ring(num(c.saved), num(c.goal)) +
          '<p class="mny-p" style="text-align:center">' + money(num(c.saved)) + ' of ' + money(num(c.goal)) + (need ? '' : ' · reached! 🎉') + '</p>' +
          (API.editable ? '<div class="mny-row center"><span class="mny-cur"><input id="mny-cadd" inputmode="decimal" placeholder="Amount"></span><button type="button" class="btn" data-cushion="add">Add</button><button type="button" class="btn ghost" data-cushion="take">Took out</button></div>' : '') + '</div>' +
      '</div>';
  }
  function ring(v, goal) {
    var p = goal > 0 ? Math.min(1, v / goal) : 0, r = 34, C = 2 * Math.PI * r;
    return '<svg class="mny-ring" viewBox="0 0 90 90" width="90" height="90"><circle cx="45" cy="45" r="' + r + '" fill="none" stroke="var(--line)" stroke-width="9"/>' +
      '<circle cx="45" cy="45" r="' + r + '" fill="none" stroke="var(--accent)" stroke-width="9" stroke-linecap="round" stroke-dasharray="' + (C * p).toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 45 45)"/>' +
      '<text x="45" y="50" text-anchor="middle" font-size="16" font-weight="700" fill="currentColor">' + Math.round(p * 100) + '%</text></svg>';
  }
  function dueRow(o) {
    var t = today(), late = o.date < t && !o.paid;
    return '<div class="mny-due' + (o.paid ? ' paid' : '') + (late ? ' late' : '') + '">' +
      (API.editable ? '<button type="button" class="mny-ck" data-paid="' + esc(o.key) + '" aria-label="' + (o.paid ? 'Mark not paid' : 'Mark paid') + '">' + (o.paid ? '✓' : '') + '</button>' : '<span class="mny-ck">' + (o.paid ? '✓' : '') + '</span>') +
      '<span class="nm">' + (API.editable ? '<button type="button" class="mny-goedit" data-goedit="' + (o.kind === 'debt' ? 'debts:' + esc(String(o.id).slice(2)) : 'bills:' + esc(o.id)) + '" title="Edit">' : '') + (o.kind === 'debt' ? '💳 ' : '') + esc(o.name) + (API.editable ? '</button>' : '') + '</span><span class="dt">' + (o.date === t ? 'Today' : short(o.date)) + (late ? ' · late?' : '') + (o.autopay ? ' · autopay' : '') + '</span><b>' + m$(o.amount) + '</b></div>' +
      (lowerAsk && lowerAsk.key === o.key ? '<div class="mny-lower">Lower the balance by <span class="mny-cur"><input id="mny-lowamt" inputmode="decimal" value="' + esc(String(lowerAsk.amt)) + '"></span>? <button type="button" class="btn sm" data-lower="yes">Yes</button><button type="button" class="link-btn sm" data-lower="no">Just mark paid</button></div>' : '');
  }

  /* --- Bills & paydays (grouped by paycheck) --- */
  function billsView() {
    var t = today(), back = allPaydays(add(t, -35), t), start = back.length ? back[back.length - 1].date : t;
    var fut = allPaydays(add(start, 1), add(t, 75)), pays = [{ date: start, items: back.length ? back[back.length - 1].items : [], amount: back.length ? back[back.length - 1].amount : 0, none: !back.length }].concat(fut).slice(0, 5);
    if (pays.length < 2) pays.push({ date: add(t, 31), items: [], amount: 0 });
    var h = '<div class="mny-card"><div class="mny-hrow"><h3>By paycheck</h3>' + (API.editable ? '<span class="grow"></span><button type="button" class="mny-jump" data-jump="mny-bills">✎ Edit bills</button><button type="button" class="mny-jump" data-jump="mny-pays">✎ Edit paychecks</button><button type="button" class="mny-jump" data-jump="mny-gas">⛽ Gas</button>' : '') + '</div><p class="mny-p">Each paycheck, and the bills it needs to cover before the next one arrives. Tick them off as you pay. Click a bill’s name to change it.</p>';
    var gasM = gasMonthly();
    if (!D.incomes.length) h += '<p class="mny-warn">Add your paychecks below to group bills by payday.</p>';
    var behind = dues(add(start, -45), add(start, -1)).filter(needsTick);
    if (behind.length) h += '<div class="mny-pay late-box"><div class="mny-pay-h"><b>⏰ Not ticked off yet</b><span>from before this paycheck</span></div>' + behind.map(dueRow).join('') + '</div>';
    for (var k = 0; k < pays.length - 1; k++) {
      var p = pays[k], until = add(pays[k + 1].date, -1), list = dues(p.date, until), gasShare = gasM ? Math.round(gasM * ((P(until) - P(p.date)) / 864e5 + 1) / (365 / 12)) : 0, sum = list.reduce(function (a, o) { return a + o.amount; }, 0) + gasShare;
      var sides = D.side.filter(function (x) { return x.date >= p.date && x.date <= until && num(x.amount); }), sideNet = sides.reduce(function (a, x) { return a + num(x.amount) * (1 - rateOf(x) / 100); }, 0);
      h += '<div class="mny-pay"><div class="mny-pay-h"><b>' + (p.none ? 'Now' : '💵 ' + nice(p.date)) + '</b>' +
        (p.none ? '' : '<span>' + p.items.map(function (x) { var key = x.inc.id + '|' + p.date; return (API.editable ? '<button type="button" class="mny-payamt' + (x.changed ? ' changed' : '') + '" data-payedit="' + key + '" title="Change this one paycheck">' : '') + esc(x.inc.who || 'Paycheck') + ' · ' + money(x.amount) + (x.changed ? ' <em>(usually ' + money(x.usual) + ')</em>' : '') + (API.editable ? ' ✎</button>' : ''); }).join(' + ') + '</span>') +
        '<span class="grow"></span><span class="mny-sm">covers until ' + short(until) + '</span></div>' +
        (p.none ? '' : p.items.filter(function (x) { return payEdit === x.inc.id + '|' + p.date; }).map(function (x) { var key = x.inc.id + '|' + p.date;
          return '<div class="mny-payedit"><span class="mny-sm">This paycheck only (' + nice(p.date) + '):</span><span class="mny-cur"><input id="mny-payov" inputmode="decimal" value="' + esc(String(x.amount)) + '"></span><button type="button" class="btn" data-paysave="' + key + '">Save</button>' + (x.changed ? '<button type="button" class="btn ghost" data-payreset="' + key + '">Back to usual (' + money(x.usual) + ')</button>' : '') + '<button type="button" class="link-btn sm" data-paycancel="1">Cancel</button></div>'; }).join('')) +
        sides.map(function (x) { return '<div class="mny-due incoming"><span class="mny-ck in">+</span><span class="nm">' + esc(srcName(x)) + '</span><span class="dt">' + short(x.date) + ' · after tax slice</span><b class="pos">+' + m$(Math.round(num(x.amount) * (1 - rateOf(x) / 100) * 100) / 100) + '</b></div>'; }).join('') +
        (list.length ? list.map(dueRow).join('') : '<div class="mny-empty">Nothing due in this stretch.</div>') +
        (gasShare ? '<div class="mny-due gasrow"><span class="mny-ck in">⛽</span><span class="nm">Gas (estimate)</span><span class="dt">for these days</span><b>' + money(gasShare) + '</b></div>' : '') +
        (p.none && !sides.length ? '' : '<div class="mny-left">Left from this stretch: <b class="' + (p.amount + sideNet - sum < 0 ? 'neg' : 'pos') + '">' + money(p.amount + sideNet - sum) + '</b></div>') + '</div>';
    }
    h += '</div>';
    h += '<div class="mny-card" id="mny-pays"><h3>Your paychecks</h3>' + incomeRows() + '</div>';
    h += '<div class="mny-card" id="mny-bills"><h3>Your bills</h3><p class="mny-p">Change anything right in the boxes. ✕ removes a bill. Card and loan minimums come from the Debts page automatically.</p>' + billRows() + '</div>';
    h += gasCard();
    return h;
  }

  function gasCard() {
    var g = gasMonthly(), PICK = [['', 'Pick a type…'], ['33', 'Small car (~33 mpg)'], ['30', 'Sedan (~30 mpg)'], ['26', 'Small SUV / crossover (~26 mpg)'], ['22', 'Large SUV / minivan (~22 mpg)'], ['19', 'Pickup truck (~19 mpg)'], ['48', 'Hybrid (~48 mpg)']];
    return '<div class="mny-card" id="mny-gas"><h3>⛽ Gas</h3><p class="mny-p">Add each car, how far you drive, and today’s gas price. It works out a monthly gas cost and adds it to your bills, spread across paychecks. For your car’s exact MPG, look it up at <a href="https://www.fueleconomy.gov/feg/findacar.shtml" target="_blank" rel="noopener">fueleconomy.gov</a>; for your local price, <a href="https://gasprices.aaa.com" target="_blank" rel="noopener">AAA gas prices</a>.</p>' +
      '<div class="mny-row"><label class="mny-sm">Gas price per gallon <span class="mny-cur"><input data-k="gasPrice" data-id="x" inputmode="decimal" placeholder="e.g. 3.05" value="' + esc(D.gasPrice || '') + '"' + RO() + '></span></label></div>' +
      '<div class="mny-rows">' + (D.cars.length ? D.cars.map(function (c) {
        var mpgPick = PICK.some(function (o) { return o[0] && o[0] === String(c.mpg); }) ? String(c.mpg) : '';
        var cm = num(c.mpg) && num(D.gasPrice) ? carMonthlyMiles(c) / num(c.mpg) * num(D.gasPrice) : 0;
        return '<div class="mny-row car"><input data-k="car.name" data-id="' + c.id + '" placeholder="Car, e.g. My Civic" value="' + esc(c.name || '') + '"' + RO() + '>' +
          '<label class="mny-sm">MPG <input data-k="car.mpg" data-id="' + c.id + '" inputmode="decimal" placeholder="e.g. 30" value="' + esc(c.mpg || '') + '"' + RO() + ' style="width:64px"></label>' +
          '<select data-k="car.mpg" data-id="' + c.id + '" aria-label="Typical MPG by car type"' + RO() + '>' + PICK.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === mpgPick ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
          '<label class="mny-sm">Drive <input data-k="car.miles" data-id="' + c.id + '" inputmode="decimal" placeholder="miles" value="' + esc(c.miles || '') + '"' + RO() + ' style="width:70px"> miles per <select data-k="car.per" data-id="' + c.id + '"' + RO() + '>' + [['day', 'day'], ['week', 'week'], ['month', 'month']].map(function (o) { return '<option value="' + o[0] + '"' + ((c.per || 'week') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
          '<span class="mny-sm">' + (cm ? '≈ <b>' + money(cm) + '</b>/mo' : '') + '</span>' +
          (API.editable ? '<button type="button" class="mny-del" data-del="cars" data-id="' + c.id + '" aria-label="Remove">✕</button>' : '') + '</div>';
      }).join('') : '<div class="mny-empty">No cars yet.</div>') +
      (API.editable ? '<button type="button" class="mny-add" data-addrow="cars">+ Add a car</button>' : '') + '</div>' +
      (g ? '<div class="mny-left">Gas each month: <b>' + money(g) + '</b> (about ' + money(g * 12 / 26) + ' per 2-week paycheck)</div>' : (D.cars.length && !num(D.gasPrice) ? '<p class="mny-warn">Add today’s gas price to see the monthly cost.</p>' : '')) + '</div>';
  }

  /* --- Debts --- */
  function debtsView() {
    var live = liveDebts(), owe = live.reduce(function (a, d) { return a + num(d.balance); }, 0);
    var h = winCards();
    if (live.length) {
      var A = simulate('snowball'), B = simulate('avalanche'), mine = D.style === 'avalanche' ? B : A, other = D.style === 'avalanche' ? A : B;
      var ord0 = order(D.style), diff = Math.round(Math.abs(A.interest - B.interest)), nowYm = ymNow();
      /* show debts in the order they'll actually be gone; anything the payment wipes out this month goes first */
      var ord = payoffOrder(D.style, mine);
      var focus = ord0.filter(function (d) { return mine.done[d.id] !== nowYm; })[0] || ord0[0];
      var doneNow = ord.filter(function (d) { return mine.done[d.id] === nowYm; });
      var tooLow = live.filter(function (d) { return num(d.min) > 0 && num(d.min) <= (num(d.balance) - promoTotal(d)) * aprOf(d) / 1200 && !d.promoEnd && num(d.balance) - promoTotal(d) > 0.01; });
      h += '<div class="mny-card"><div class="mny-big"><span>You owe</span><b>' + money(owe) + '</b>' +
        (mine.stuck ? '<em>Payments don’t cover the interest yet: see below</em>' : '<em>All debts paid off by <b>' + ymNice(mine.end) + '</b> · ' + (mine.months <= 1 ? 'this month' : spanWords(mine.months) + ' to go') + '</em>') + '</div>' +
        '<div class="mny-focus"><div>🎯 <b>Focus on: ' + esc(focus.name || 'this debt') + '</b> (' + money(num(focus.balance)) + ')' + (mine.done[focus.id] ? ' · paid off <b>' + ymNice(mine.done[focus.id]) + '</b>' : '') + '</div><p>Pay the minimum on everything else. Anything extra goes here.</p></div>' + promoNotes(live, mine) +
        (API.editable ? '<div class="mny-row"><button type="button" class="mny-jump" data-jump="mny-debts">✎ Edit your debts</button></div>' : '') +
        '<div class="mny-row"><span class="mny-lbl">Style</span><div class="mny-seg">' +
          '<button type="button" class="' + (D.style !== 'avalanche' ? 'on' : '') + '" data-style="snowball">Quick wins</button><button type="button" class="' + (D.style === 'avalanche' ? 'on' : '') + '" data-style="avalanche">Save most</button></div>' + i(D.style === 'avalanche' ? 'avalanche' : 'snowball') +
          '</div>' +
        '<div class="mny-cmp">' + [['snowball', 'Quick wins', A], ['avalanche', 'Save most', B]].map(function (o) {
          var on = (D.style === 'avalanche') === (o[0] === 'avalanche');
          return '<button type="button" class="mny-cmpc' + (on ? ' on' : '') + '" data-style="' + o[0] + '"><b>' + o[1] + (on ? ' <span class="mny-sm">(your plan)</span>' : '') + '</b>' +
            '<span>Interest you’ll pay: <b>' + (o[2].stuck ? 'keeps growing' : money(o[2].interest)) + '</b></span>' +
            '<span>Debt-free: <b>' + (o[2].stuck ? 'not yet' : ymNice(o[2].end)) + '</b></span></button>';
        }).join('') + '</div>' +
        '<p class="mny-sm mny-cmpn">' + (diff >= 1 && !A.stuck && !B.stuck ? (B.interest < A.interest ? '“Save most” costs <b>' + money(diff) + ' less</b> in interest overall. “Quick wins” gets small debts gone sooner, which can feel more motivating.' : '“Quick wins” costs <b>' + money(diff) + ' less</b> here, so it’s the better deal too.') : 'Both ways cost about the same here, so pick whichever feels better.') + '</p>' +
        '<div class="mny-row"><span class="mny-lbl">Extra each month ' + i('extra') + '</span><span class="mny-cur"><input data-k="extra" data-id="x" inputmode="decimal" placeholder="0" value="' + esc(D.extra || '') + '"' + RO() + '></span></div>' +
        (freedDebts().length ? '<label class="mny-chk" style="margin:-2px 0 8px"><input type="checkbox" data-k="rollover" data-id="x"' + (D.rollover !== false ? ' checked' : '') + RO() + '> Keep paying what used to go to ' + freedDebts().map(function (d) { return '<b>' + esc(d.name || 'a paid-off debt') + '</b>'; }).join(', ') + ' (+' + money(freedDebts().reduce(function (a, d) { return a + num(d.min); }, 0)) + '/month) toward the next debt</label>' : '') +
        '<div class="mny-order"><div class="mny-sm mny-ordh">In the order they’ll be paid off</div>' + ord.map(function (d, ix) { var now = mine.done[d.id] === nowYm; return '<div class="mny-ordrow' + (now ? ' now' : '') + '" data-goedit="debts:' + esc(d.id) + '" role="button" tabindex="0" title="Show this debt below"><span class="n">' + (ix + 1) + '</span>' + esc(d.name || 'Debt') + (now ? ' <span class="mny-fin">🏁 last payment this month</span>' : '') + '<span class="grow"></span><span class="mny-sm">paid off ' + (mine.done[d.id] ? ymNice(mine.done[d.id]) : '—') + '</span></div>'; }).join('') + '</div>' +
        timeline(ord, mine) +
        (tooLow.length ? '<p class="mny-warn">Heads up: the minimum on ' + tooLow.map(function (d) { return '<b>' + esc(d.name || 'a debt') + '</b>'; }).join(', ') + ' barely covers (or doesn’t cover) its interest, so the balance won’t shrink much without extra.</p>' : '') +
        '</div>';
    }
    var stale = D.debts.filter(function (d) { return num(d.balance) > 0 && aprOf(d) > 0 && (d.balAt || d.added || '') && (P(today()) - P(d.balAt || d.added)) / 864e5 > 31; });
    var won = D.debts.filter(function (d) { return num(d.balance) <= 0 && d.paidOff; }), paidTot = paidSoFar();
    if (paidTot > 0 || won.length) h += '<div class="mny-card mny-wins"><h3>🏆 Progress</h3>' + (paidTot > 0 ? '<p class="mny-p">You’ve paid <b>' + money(paidTot) + '</b> off your debts since you started logging payments.</p>' : '') +
      (won.length ? '<div class="mny-sm" style="margin-bottom:4px"><b>Paid off</b></div>' + won.map(function (d) { return '<details class="mny-wonrow" data-winid="see-' + d.id + '"><summary>🎉 <b>' + esc(d.name || 'Debt') + '</b> <span class="mny-sm">· ' + short(d.paidOff) + ', ' + P(d.paidOff).getFullYear() + ' · See stats</span></summary>' + winBody(d) + '</details>'; }).join('') : '') + '</div>';
    if (stale.length) h += '<div class="mny-card mny-check"><b>🧾 Monthly check:</b> interest changes balances a little each month. Look at your latest statement and type the real balance for ' + stale.map(function (d) { return '<button type="button" class="mny-link" data-goedit="debts:' + d.id + '">' + esc(d.name || 'this debt') + '</button>'; }).join(', ') + '.</div>';
    h += '<div class="mny-card" id="mny-debts"><h3>Your debts</h3><p class="mny-p">Change anything right in the boxes; ✕ removes a debt. Made a payment? Type it next to <b>Paid</b> and the balance goes down. Fill in what you know. Interest % is on your statement or card app (often called APR). Last year’s taxes owed? Add it here as “IRS”.</p>' + debtRows(true) + '</div>';
    return h;
  }
  function promoNotes(live, sim) {
    var rows = [];
    live.forEach(function (d) {
      livePromos(d).forEach(function (q) {
        var k = ymGap(ymNow(), ymOf(q.by)) + 1, per = num(q.amount) / k;
        rows.push('<li>⏰ <b>' + esc(d.name || 'Debt') + '</b>: pay <b>' + money(num(q.amount)) + '</b> by <b>' + short(q.by) + ', ' + P(q.by).getFullYear() + '</b> to keep 0% · about <b>' + m$(Math.ceil(per)) + '</b>/month for ' + k + ' month' + (k === 1 ? '' : 's') + '</li>');
      });
      if (sim.lost && sim.lost[d.id]) rows.push('<li class="neg">⚠️ With what you pay now, a 0% deadline on <b>' + esc(d.name || 'a debt') + '</b> would be missed, and the card could charge all the back interest. Pay a bit more there first.</li>');
    });
    return rows.length ? '<div class="mny-promo"><b>0% deadlines</b><ul>' + rows.join('') + '</ul><p class="mny-sm">These payments are already counted in your plan and on the Bills page. Miss one, and cards like PayPal Credit can charge the interest from the whole promo period.</p></div>' : '';
  }
  function timeline(ord, sim) {
    if (!sim.months || sim.stuck) return '';
    var n = sim.months, t = P(today()), base = t.getFullYear() * 12 + t.getMonth(), prev = 0;
    var rows = ord.map(function (d) {
      var ym = sim.done[d.id]; if (!ym) return ''; var a = ym.split('-'), idx = (+a[0]) * 12 + (+a[1] - 1) - base;
      var left = prev / n * 100, w = Math.max(1.5, (idx - prev) / n * 100), full = idx / n * 100; prev = Math.max(prev, idx);
      return '<div class="mny-tl"><span class="nm">' + esc(d.name || 'Debt') + '</span><span class="tr"><i class="pay" style="width:' + full.toFixed(1) + '%"></i><i class="focus" style="left:' + left.toFixed(1) + '%;width:' + w.toFixed(1) + '%"></i></span></div>';
    }).join('');
    return '<div class="mny-tlw"><div class="mny-sm" style="margin:8px 0 4px">Timeline: darker = when it’s your focus</div>' + rows +
      '<div class="mny-tl axis"><span class="nm"></span><span class="tr"><em>now</em><em>' + ymNice(sim.end) + '</em></span></div></div>';
  }

  function srcName(x) { var s0 = D.sources.filter(function (q) { return q.id === x.src; })[0]; return s0 ? (s0.name || 'Unnamed') : (x.from || 'Side income'); }
  /* oldest first; a just-added payout stays at the bottom until you leave its line, then it slots into place */
  var fresh = {}, freshN = 0;
  function byDateFresh(list) {
    return list.slice().sort(function (a, b) {
      var fa = fresh[a.id], fb = fresh[b.id];
      if (fa || fb) return (fa || 0) - (fb || 0);
      return (a.date || '') < (b.date || '') ? -1 : (a.date || '') > (b.date || '') ? 1 : 0;
    });
  }
  var hideMoved = false;
  function yearPayouts() {
    var yr = String(P(today()).getFullYear());
    var all = D.side.filter(function (x) { return (x.date || '').slice(0, 4) === yr || fresh[x.id]; });
    var shown = hideMoved ? all.filter(function (x) { return !x.moved || fresh[x.id]; }) : all;
    var nMoved = all.filter(function (x) { return x.moved; }).length;
    return '<div class="mny-row" style="justify-content:space-between;margin:2px 0 6px"><span class="mny-sm">' + all.length + ' payout' + (all.length === 1 ? '' : 's') + ' in ' + yr + (nMoved ? ' · ' + nMoved + ' moved to savings' : '') + '</span>' +
      (nMoved ? '<label class="mny-chk"><input type="checkbox" data-hidemoved' + (hideMoved ? ' checked' : '') + '> Hide moved</label>' : '') + '</div>' +
      payoutRows(byDateFresh(shown), { empty: hideMoved && all.length ? 'All moved to savings. 🎉' : 'No payouts logged yet this year.', addLabel: shown.length ? '+ Add another payout' : '+ Add a payout' });
  }
  function payoutRows(list, opts) {
    return '<div class="mny-rows">' + (list.length ? list.map(function (x) {
      var part = num(x.amount) * rateOf(x) / 100;
      return '<div class="mny-row payout' + (x.moved ? ' moved' : '') + '">' + dsel('side.date', x.id, x.date || '', -2, 0) + '<span class="mny-from">' +
        (D.sources.length ? '<select data-k="side.src" data-id="' + x.id + '"' + RO() + '>' + D.sources.map(function (q) { return '<option value="' + q.id + '"' + (x.src === q.id ? ' selected' : '') + '>' + esc(q.name || 'Unnamed') + '</option>'; }).join('') + '<option value=""' + (!x.src ? ' selected' : '') + '>Other…</option></select>' : '') +
        ((!D.sources.length || !x.src) ? '<input data-k="side.from" data-id="' + x.id + '" placeholder="From, e.g. client name" value="' + esc(x.from || '') + '"' + RO() + '>' : '') + '</span>' +
        '<span class="mny-cur"><input data-k="side.amount" data-id="' + x.id + '" inputmode="decimal" placeholder="Amount" value="' + esc(x.amount || '') + '"' + RO() + '></span>' +
        '<label class="mny-sm mny-ratein" title="Tax % for this payout. Leave empty to use the usual %.">at <input data-k="side.rate" data-id="' + x.id + '" inputmode="decimal" placeholder="' + esc(String(rateOf(Object.assign({}, x, { rate: '' })))) + '" value="' + esc(x.rate || '') + '"' + RO() + '>%</label>' +
        '<span class="mny-sm mny-aside">→ set aside <b>' + m$(Math.round(part * 100) / 100) + '</b></span>' +
        '<label class="mny-chk"><input type="checkbox" data-k="side.moved" data-id="' + x.id + '"' + (x.moved ? ' checked' : '') + RO() + '> Moved to savings</label>' +
        (API.editable ? '<button type="button" class="mny-del" data-del="side" data-id="' + x.id + '" aria-label="Remove">✕</button>' : '') + '</div>';
    }).join('') : (opts && opts.empty === '' ? '' : '<div class="mny-empty">' + (opts && opts.empty || 'No payouts logged yet.') + '</div>')) +
      (API.editable && !(opts && opts.noAdd) ? '<button type="button" class="mny-add" data-addrow="side"' + (opts && opts.past ? ' data-past="1"' : '') + '>' + ((opts && opts.addLabel) || '+ Log a payout') + '</button>' : '') + '</div>';
  }

  /* --- Income: paychecks + side income together --- */
  function incomeView() {
    var t = P(today()), y = t.getFullYear(), m = t.getMonth(), from = S(new Date(y, m, 1)), to = S(new Date(y, m, dim(y, m))), yFrom = y + '-01-01';
    var payM = allPaydays(from, to).reduce(function (a, p) { return a + p.amount; }, 0);
    var sideM = D.side.filter(function (x) { return x.date >= from && x.date <= to; }).reduce(function (a, x) { return a + num(x.amount); }, 0);
    var sideY = D.side.filter(function (x) { return x.date >= yFrom && x.date <= today(); }), T = taxYear(y);
    var bySrc = {}; sideY.forEach(function (x) { var k = srcName(x); bySrc[k] = (bySrc[k] || 0) + num(x.amount); });
    var older = byDateFresh(D.side.filter(function (x) { return (x.date || '').slice(0, 4) < String(y) && !fresh[x.id]; }));
    return '<div class="mny-card"><h3>' + esc(monthName(y, m)) + '</h3><div class="mny-stats">' +
        '<div><span>Paychecks</span><b>' + money(payM) + '</b></div><div><span>Side income</span><b>' + money(sideM) + '</b></div>' +
        '<div><span>Total in</span><b>' + money(payM + sideM) + '</b></div>' +
        '<div class="' + (T.should - T.moved > 0.5 ? 'todo' : 'ok') + '"><span>Taxes still to move (' + y + ')</span><b>' + money(Math.max(0, T.should - T.moved)) + '</b></div></div></div>' +
      '<div class="mny-card"><h3>💵 Paychecks</h3><p class="mny-p">Regular pay that arrives on a schedule. Use take-home (after tax).</p>' + incomeRows() + '</div>' +
      '<div class="mny-card"><h3>🧾 Side &amp; contract income</h3><p class="mny-p">Pay that arrives at random times and has <b>no tax taken out</b>. Log each payout when it lands, and the app shows the slice (' + esc(num(D.taxRate)) + '%) to move to savings for taxes. ' + i('taxrate') + '</p>' +
        '<div class="mny-lbl" style="margin:4px 0 6px">Where it comes from</div><div class="mny-chips">' +
        D.sources.map(function (q) { return '<span class="mny-chip"><input data-k="src.name" data-id="' + q.id + '" placeholder="Client name" value="' + esc(q.name || '') + '"' + RO() + '><label class="mny-ratein" title="Tax % for this client. Leave empty to use the usual %."><input data-k="src.rate" data-id="' + q.id + '" inputmode="decimal" placeholder="' + esc(String(num(D.taxRate))) + '" value="' + esc(q.rate || '') + '"' + RO() + '>%</label>' + (bySrc[q.name || 'Unnamed'] ? '<em>' + money(bySrc[q.name || 'Unnamed']) + ' this year</em>' : '') + (API.editable ? '<button type="button" class="mny-del" data-del="sources" data-id="' + q.id + '" aria-label="Remove">✕</button>' : '') + '</span>'; }).join('') +
        (API.editable ? '<button type="button" class="mny-add" data-addrow="sources">+ Add a source</button>' : '') + '</div>' +
        '<div class="mny-lbl" style="margin:14px 0 6px">Payouts this year</div>' + yearPayouts() +
        (older.length ? '<details class="mny-older"><summary>Earlier years (' + older.length + ')</summary>' + payoutRows(older.reverse(), { noAdd: true }) + '</details>' : '') +
        '<p class="mny-sm" style="margin-top:8px">The same list is on the <a href="#" class="mny-link" data-tab="taxes">1099 Tax %</a> page.</p></div>';
  }

  /* --- Taxes (side / contract income) --- */
  function taxesView() {
    var yr = P(today()).getFullYear(), T = taxYear(yr), rate = num(D.taxRate);
    return '<div class="mny-card"><h3>Taxes on side income · ' + yr + '</h3>' +
      '<p class="mny-p">Taxes aren’t taken out of contract pay, so it helps to move a slice into savings (like your HYSA) each time you’re paid, then pay the IRS from there.</p>' +
      '<div class="mny-row"><span class="mny-lbl">Usually set aside</span><input class="mny-pct" data-k="taxRate" data-id="x" inputmode="decimal" value="' + esc(rate) + '"' + RO() + '><span>% of each payout</span>' + i('taxrate') + '</div>' +
      '<p class="mny-sm" style="margin:2px 0 10px">Need a different % for one client or one payout? Set it next to that client on the Income page, or next to the payout below.</p>' +
      '<div class="mny-stats"><div><span>Earned</span><b>' + money(T.earned) + '</b></div><div><span>Should be set aside</span><b>' + money(T.should) + '</b></div><div><span>Moved to savings</span><b>' + money(T.moved) + '</b>' + (T.cu.saved > 0.5 ? '<small class="mny-sm" style="display:block;font-weight:400">incl. ' + money(T.cu.saved) + ' set aside earlier</small>' : '') + '</div><div class="' + (T.should - T.moved > 0.5 ? 'todo' : 'ok') + '"><span>Still to move</span><b>' + money(Math.max(0, T.should - T.moved)) + '</b></div></div>' +
      '</div>' +
      '<div class="mny-card"><h3>Payouts this year</h3><p class="mny-p">Every contract or side payout, oldest first. Got paid earlier this year before you started here? Add those too, with their real dates. Tick <b>Moved to savings</b> once you’ve put the tax slice aside. This is the same list as on the <a href="#" class="mny-link" data-tab="income">Income</a> page.</p>' + yearPayouts() + '</div>' +
      '<div class="mny-card mny-info"><h3>Good to know</h3><ul>' +
        '<li>The IRS expects tax on side income to be paid <b>during</b> the year, usually in four quarterly payments. Paying it all at the end can mean a penalty. A tax professional can tell you if that applies to you.</li>' +
        '<li>Owe from last year? Add it on the <a href="#" class="mny-link" data-tab="debts">Debts</a> page (e.g. “IRS 2025”) with your payment plan amount.</li>' +
      '</ul></div>';
  }

  /* --- Savings goals --- */
  function reachBy(left, monthly) {
    if (left <= 0) return 'Reached! 🎉'; if (!monthly) return 'Add a monthly amount to see when';
    var n = Math.ceil(left / monthly), d = P(today()); d.setMonth(d.getMonth() + n);
    return 'At ' + money(monthly) + '/mo: <b>' + d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) + '</b> (' + spanWords(n) + ')';
  }
  function goalCard(g, isCushion) {
    var saved = num(isCushion ? D.cushion.saved : g.saved), target = num(isCushion ? D.cushion.goal : g.target), monthly = num(isCushion ? D.cushion.monthly : g.monthly), id = isCushion ? 'cushion' : g.id;
    var k = isCushion ? 'cush' : 'goal';
    return '<div class="mny-card mny-goal">' +
      '<div class="mny-goal-h">' + ring(saved, target) + '<div class="mny-goal-t">' +
        (isCushion ? '<h3>🛟 Cushion ' + i('cushion') + '</h3>' : '<input class="mny-gname" data-k="goal.name" data-id="' + id + '" placeholder="Goal, e.g. Trip, New laptop" value="' + esc(g.name || '') + '"' + RO() + '>') +
        '<div class="mny-sm">' + money(saved) + ' of ' + money(target) + '</div><div class="mny-sm">' + reachBy(target - saved, monthly) + '</div></div>' +
        (!isCushion && API.editable ? '<button type="button" class="mny-del" data-del="goals" data-id="' + id + '" aria-label="Remove goal">✕</button>' : '') + '</div>' +
      '<div class="mny-row"><label class="mny-sm">Goal <span class="mny-cur"><input data-k="' + k + '.target" data-id="' + id + '" inputmode="decimal" value="' + esc(target || '') + '"' + RO() + '></span></label>' +
        '<label class="mny-sm">Each month <span class="mny-cur"><input data-k="' + k + '.monthly" data-id="' + id + '" inputmode="decimal" placeholder="0" value="' + esc(monthly || '') + '"' + RO() + '></span></label></div>' +
      (API.editable ? '<div class="mny-row"><span class="mny-cur"><input class="mny-gadd" data-for="' + id + '" inputmode="decimal" placeholder="Amount"></span><button type="button" class="btn" data-gadd="' + id + '" data-dir="1">Add</button><button type="button" class="btn ghost" data-gadd="' + id + '" data-dir="-1">Took out</button></div>' : '') +
      logHtml(id, isCushion ? D.cushion : g) + '</div>';
  }
  /* big events (e.g. a wedding): a date, a list of costs, and money set aside for it */
  function monthsUntil(date) { if (!date) return 0; var a = P(today()), b = P(date); return Math.max(0, (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth())); }
  /* a cost can be paid in full (tick) or bit by bit (deposit / partial payments) */
  /* a cost is one line, or a group broken down into items (amount × price each, optionally per guest) */
  function partQty(q, ev) { return num(q.qty) * (q.per === 'guest' ? num(ev && ev.guests) : 1); }
  function partTotal(q, ev) { return partQty(q, ev) * num(q.each); }
  function isGroup(x) { return Array.isArray(x.parts) && x.parts.length > 0; }
  function itemCost(x, ev) { return isGroup(x) ? x.parts.reduce(function (a, q) { return a + partTotal(q, ev); }, 0) : num(x.cost); }
  function evPaid(x, ev) { var c = itemCost(x, ev); return x.paid ? c : Math.min(c || Infinity, num(x.paidAmt)); }
  var evOpen = {};
  function eventCard(ev) {
    var items = ev.items || [], total = items.reduce(function (a, x) { return a + itemCost(x, ev); }, 0);
    var paid = items.reduce(function (a, x) { return a + evPaid(x, ev); }, 0), pot = num(ev.saved);
    var need = Math.max(0, total - paid - pot), mo = monthsUntil(ev.date), per = need > 0 ? (mo > 0 ? need / mo : need) : 0;
    var ready = total > 0 ? Math.min(1, (paid + pot) / total) : 0;
    return '<div class="mny-card mny-event"><div class="mny-goal-h">' + ring(paid + pot, total) +
      '<div class="mny-goal-t"><input class="mny-gname" data-k="ev.name" data-id="' + ev.id + '" placeholder="Event, e.g. Our wedding" value="' + esc(ev.name || '') + '"' + RO() + '>' +
        '<div class="mny-row" style="gap:14px"><label class="mny-sm">When ' + dsel('ev.date', ev.id, ev.date || '', 0, 6) + '' + (ev.date ? ' · ' + (mo > 0 ? spanWords(mo) + ' away' : 'this month') : '') + '</label>' +
        '<label class="mny-sm">Guests <input class="mny-guests" data-k="ev.guests" data-id="' + ev.id + '" inputmode="numeric" placeholder="e.g. 120" value="' + esc(ev.guests || '') + '"' + RO() + '></label></div></div>' +
        (API.editable ? '<button type="button" class="mny-del" data-del="events" data-id="' + ev.id + '" aria-label="Remove event">✕</button>' : '') + '</div>' +
      '<div class="mny-stats"><div><span>Total cost</span><b>' + money(total) + '</b></div><div><span>Already paid</span><b>' + money(paid) + '</b></div><div><span>Saved for it</span><b>' + money(pot) + '</b></div>' +
        '<div class="' + (need > 0 ? 'todo' : 'ok') + '"><span>Still need</span><b>' + money(need) + '</b></div></div>' +
      (need > 0 && ev.date ? '<p class="mny-plan">👉 Save about <b>' + money(Math.ceil(per)) + ' a month</b> to be ready by ' + esc(P(ev.date).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })) + '.</p>' : (total > 0 && need <= 0 ? '<p class="mny-plan">🎉 Fully covered!</p>' : '')) +
      '<div class="mny-lbl" style="margin:12px 0 6px">What it costs</div><div class="mny-rows">' +
      (items.length ? items.map(function (x) {
        var key = ev.id + '|' + x.id, grp = isGroup(x), open = grp && evOpen[key] !== false;
        var pd = evPaid(x, ev), c = itemCost(x, ev), full = x.paid || (c > 0 && pd >= c - 0.005), part = !full && pd > 0;
        var row = '<div class="mny-row evitem' + (grp ? ' evgroup' : '') + (full ? ' done' : '') + '">' +
          (grp ? '<button type="button" class="mny-evfold" data-evfold="' + key + '" aria-expanded="' + open + '" aria-label="' + (open ? 'Fold' : 'Open') + '">' + (open ? '▾' : '▸') + '</button>' : '') +
          '<input data-k="evi.name" data-id="' + key + '" placeholder="' + (grp ? 'Group, e.g. Food, Drinks' : 'e.g. Venue, Photographer, Dress') + '" value="' + esc(x.name || '') + '"' + RO() + '>' +
          (grp ? '<span class="mny-evtot"><b>' + money(Math.round(c * 100) / 100) + '</b><small>' + x.parts.length + ' item' + (x.parts.length === 1 ? '' : 's') + '</small></span>'
               : '<span class="mny-cur"><input data-k="evi.cost" data-id="' + key + '" inputmode="decimal" placeholder="Cost" value="' + esc(x.cost || '') + '"' + RO() + '></span>') +
          (x.paid ? '<span class="mny-evpaid"></span>' : '<label class="mny-sm mny-evpaid">Paid so far <span class="mny-cur"><input data-k="evi.paidAmt" data-id="' + key + '" inputmode="decimal" placeholder="0" value="' + esc(x.paidAmt || '') + '"' + RO() + '></span></label>') +
          '<label class="mny-chk"><input type="checkbox" data-k="evi.paid" data-id="' + key + '"' + (x.paid ? ' checked' : '') + RO() + '> Paid in full</label>' +
          '<span class="mny-sm mny-evleft">' + (part ? '<b>' + money(c - pd) + '</b> left' : full && !x.paid ? '✓ all paid' : '') + '</span>' +
          (API.editable ? '<button type="button" class="mny-del" data-delitem="' + key + '" aria-label="Remove">✕</button>' : '') + '</div>';
        if (!grp) return row + (API.editable ? '<button type="button" class="mny-evbreak" data-evbreak="' + key + '">Break down</button>' : '');
        if (!open) return '<div class="mny-evg">' + row + '</div>';
        return '<div class="mny-evg">' + row + '<div class="mny-evparts"><div class="mny-evph"><span>Item</span><span>Amount</span><span></span><span>Each</span><span>Total</span><span></span></div>' +
          x.parts.map(function (q) {
            var pk = key + '|' + q.id, qq = partQty(q, ev);
            return '<div class="mny-evpart"><input data-k="evp.name" data-id="' + pk + '" placeholder="e.g. Cauliflower wings" value="' + esc(q.name || '') + '"' + RO() + '>' +
              '<span class="mny-evq"><input data-k="evp.qty" data-id="' + pk + '" placeholder="e.g. 6 trays" value="' + esc(q.qty || '') + '"' + RO() + '>' +
              '<label class="mny-chk" title="Multiply by the guest count"><input type="checkbox" data-k="evp.per" data-id="' + pk + '"' + (q.per === 'guest' ? ' checked' : '') + RO() + '> per guest</label>' +
              (q.per === 'guest' ? '<small>' + (num(ev.guests) ? '= ' + (Math.round(qq * 100) / 100) + ' for ' + num(ev.guests) + ' guests' : 'add a guest count above') + '</small>' : '') + '</span>' +
              '<span class="mny-x">×</span><span class="mny-cur"><input data-k="evp.each" data-id="' + pk + '" inputmode="decimal" placeholder="Each" value="' + esc(q.each || '') + '"' + RO() + '></span>' +
              '<b class="mny-evpt">' + money(Math.round(partTotal(q, ev) * 100) / 100, partTotal(q, ev) % 1 !== 0) + '</b>' +
              (API.editable ? '<button type="button" class="mny-del" data-evpdel="' + pk + '" aria-label="Remove item">✕</button>' : '<span></span>') + '</div>';
          }).join('') + (API.editable ? '<button type="button" class="mny-add soft" data-evpadd="' + key + '">+ Add an item</button>' : '') + '</div></div>';
      }).join('') : '<div class="mny-empty">Add what it’ll cost: venue, food, outfits, travel… Rough guesses are fine.</div>') +
      (API.editable ? '<button type="button" class="mny-add" data-additem="' + ev.id + '">+ Add a cost</button>' : '') + '</div>' +
      (API.editable ? '<div class="mny-row" style="margin-top:12px"><span class="mny-sm">Money set aside for it:</span><span class="mny-cur"><input class="mny-gadd" data-for="ev:' + ev.id + '" inputmode="decimal" placeholder="Amount"></span><button type="button" class="btn" data-gadd="ev:' + ev.id + '" data-dir="1">Add</button><button type="button" class="btn ghost" data-gadd="ev:' + ev.id + '" data-dir="-1">Took out</button></div>' : '') + logHtml('ev:' + ev.id, ev) +
      '</div>';
  }
  function savingsView() {
    var total = num(D.cushion.saved) + D.goals.reduce(function (a, g) { return a + num(g.saved); }, 0) + D.events.reduce(function (a, ev) { return a + num(ev.saved); }, 0);
    return '<div class="mny-card"><h3>Savings</h3><p class="mny-p">Start with a small cushion for surprises, then add goals for things you’re saving up for. Tap <b>Add</b> each time you put money aside. Total saved: <b>' + money(total) + '</b></p></div>' +
      '<div class="mny-goals">' + goalCard(null, true) + D.goals.map(function (g) { return goalCard(g, false); }).join('') + '</div>' +
      (API.editable ? '<button type="button" class="mny-add" data-addrow="goals">+ Add a savings goal</button>' : '') +
      (D.events.length ? '<div class="mny-sec-h">🎉 Big events</div>' + D.events.map(eventCard).join('') : '') +
      (API.editable ? '<button type="button" class="mny-add soft" data-addrow="events">+ Plan a big event (wedding, move, baby…)</button>' : '');
  }

  /* --- Settings --- */
  function moreView() {
    return '<div class="mny-card"><h3>Money settings</h3>' +
      '<label class="mny-chk big"><input type="checkbox" data-k="showOnToday" data-id="x"' + (D.showOnToday ? ' checked' : '') + RO() + '> Show money that’s due on my <b>Today</b> page</label>' +
      '<div class="mny-row"><span class="mny-lbl">Cushion goal ' + i('cushion') + '</span><span class="mny-cur"><input data-k="cgoal" data-id="x" inputmode="decimal" value="' + esc(D.cushion.goal || '') + '"' + RO() + '></span></div>' +
      (API.editable ? '<div class="mny-row"><button type="button" class="btn ghost" data-step="1">Go through setup again</button></div>' : '') + '</div>';
  }

  /* ---------------- Today card ---------------- */
  function todayCard(el) {
    if (!loaded || !D || !D.showOnToday) return false;
    var t = today(), list = dues(add(t, -7), add(t, 3)).filter(needsTick);
    var pays = allPaydays(t, t);
    if (!list.length && !pays.length) return false;
    el.innerHTML = '<h3>💰 Money<button class="link-btn sm" data-mny-open>Open</button></h3>' +
      (pays.length ? '<div class="mny-payday">💵 Payday today: ' + pays[0].items.map(function (x) { return esc(x.inc.who || 'Paycheck'); }).join(' + ') + ' · ' + money(pays[0].amount) + '</div>' : '') +
      list.map(dueRow).join('');
    if (!el._mny) {
      el._mny = true;
      el.addEventListener('click', function (e) {
        var p = e.target.closest('[data-paid]'); if (p) { e.stopPropagation(); togglePaid(p.getAttribute('data-paid'), true); refreshToday(); return; }
        var lw = e.target.closest('[data-lower]'); if (lw) { e.stopPropagation(); answerLower(lw); return; }
        if (e.target.closest('[data-mny-open]')) { e.stopPropagation(); tab = 'bills'; API.openView(); }
      });
    }
    return true;
  }
  function answerLower(t) {
    var la = lowerAsk; lowerAsk = null;
    if (la && t.getAttribute('data-lower') === 'yes') { var box = t.closest('.mny-lower'), li2 = box && box.querySelector('#mny-lowamt'), ld = findIn('debts', la.id); if (ld) payDebt(ld, li2 ? num(li2.value) : la.amt, la.key); }
    save(); draw(); refreshToday();
  }
  /* paying a debt: lowers the balance and keeps a little history you can undo */
  var lowerAsk = null;
  function payDebt(d, amt, key) {
    amt = Math.min(Math.round(amt * 100) / 100, num(d.balance)); if (!(amt > 0)) return 0;
    d.balance = String(Math.round((num(d.balance) - amt) * 100) / 100); d.payments = (d.payments || []).concat({ id: uid(), d: today(), a: amt, key: key || '' }).slice(-120);
    if (num(d.balance) <= 0.005) { markPaidOff(d); API.toast('🎉 ' + (d.name || 'That debt') + ' is paid off!'); } else API.toast('Paid ' + money(amt) + ' on ' + (d.name || 'that debt') + ' · ' + money(num(d.balance)) + ' left');
    return amt;
  }
  function unpayDebt(d, pid) { var p0 = (d.payments || []).filter(function (x) { return x.id === pid; })[0]; if (!p0) return; d.balance = String(Math.round((num(d.balance) + num(p0.a)) * 100) / 100); d.paidOff = ''; d.win = null; d.payments = d.payments.filter(function (x) { return x.id !== pid; }); }
  /* ---- paid-off celebration: stats are saved the moment a debt hits $0 ---- */
  function mBetween(a, b) { var x = P(a), y = P(b); return Math.max(1, (y.getFullYear() - x.getFullYear()) * 12 + y.getMonth() - x.getMonth() + (y.getDate() >= x.getDate() ? 0 : -1) + 1); }
  function minOnly(bal, apr, mn) { var r = apr / 1200, n = 0, it = 0; if (!(mn > 0)) return null; while (bal > 0.005 && n < 600) { var i = bal * r; if (mn <= i + 0.005) return null; bal += i; it += i; bal -= Math.min(mn, bal); n++; } return n >= 600 ? null : { months: n, interest: it }; }
  function winStats(d) {
    var pays = (d.payments || []).slice().sort(function (a, b) { return a.d < b.d ? -1 : 1; }), paid = pays.reduce(function (a, x) { return a + num(x.a); }, 0);
    var end = d.paidOff || today(), first = pays.length ? pays[0].d : (d.added || end), months = mBetween(first, end), apr = aprOf(d);
    /* balance when you started paying: the amount that your logged payments, with interest, brought to $0 */
    var startOf = function (B) { var b = B, mi = 0, ym0 = first.slice(0, 7); pays.forEach(function (x) { var k = ymGap(ym0, x.d.slice(0, 7)); while (mi < k) { b += b * apr / 1200; mi++; } b -= num(x.a); }); return b; };
    var lo = 0, hi = Math.max(paid, 1), start = paid;
    if (pays.length && apr > 0) { for (var it = 0; it < 50; it++) { var mid = (lo + hi) / 2; if (startOf(mid) > 0) hi = mid; else lo = mid; } start = Math.round(lo * 100) / 100; }
    var mo = minOnly(start, apr, num(d.min)), actualInt = Math.max(0, paid - start);
    var live = liveDebts().filter(function (x) { return x.id !== d.id; }), ord = order(D.style).filter(function (x) { return x.id !== d.id; }), sim = simulate(D.style), next = ord[0];
    var owe = live.reduce(function (a, x) { return a + num(x.balance); }, 0), all = paidSoFar();
    var startOfDebt = function (x) { return x.startBal != null ? num(x.startBal) : num(x.balance) + (x.payments || []).reduce(function (a, q) { return a + num(q.a); }, 0); };
    var totalStart = D.debts.reduce(function (a, x) { return a + startOfDebt(x); }, 0);
    return { at: end, paid: Math.round(paid * 100) / 100, months: months, start: start, apr: apr, perMonth: Math.round(start * apr / 1200 * 100) / 100,
      sooner: mo ? Math.max(0, mo.months - months) : null, never: !mo && num(d.min) > 0 && apr > 0, saved: mo ? Math.max(0, Math.round(mo.interest - actualInt)) : null,
      freed: num(d.min), next: next ? next.name || 'your next debt' : '', nextBy: next && sim.done[next.id] ? sim.done[next.id] : '',
      thisStart: Math.round(startOfDebt(d)), totalStart: Math.round(totalStart), totalNow: Math.round(owe),
      nth: D.debts.filter(function (x) { return num(x.balance) <= 0 && x.paidOff; }).length, total: D.debts.length, allPaid: Math.round(all), pct: all + owe > 0 ? Math.round(all / (all + owe) * 100) : 100 };
  }
  function moYr(n) { var y = Math.floor(n / 12), m = n % 12; return (y ? y + ' yr' + (y > 1 ? 's' : '') : '') + (y && m ? ' ' : '') + (m || !y ? m + ' mo' : ''); }
  function winBody(d) {
    var w = d.win || winStats(d), R = function (v, pre, suf, fmt) { return '<b data-roll="' + v + '"' + (pre ? ' data-pre="' + pre + '"' : '') + (suf ? ' data-suf="' + suf + '"' : '') + (fmt ? ' data-fmt="' + fmt + '"' : '') + '>' + (pre || '') + (fmt === 'pct' ? v + '%' : money(v)) + (suf || '') + '</b>'; };
    var st = function (l, v, sub, cls) { return '<div class="mny-winst' + (cls ? ' ' + cls : '') + '"><span>' + l + '</span>' + v + (sub ? '<small>' + sub + '</small>' : '') + '</div>'; };
    if (w.totalStart == null) { var w2 = winStats(d); w = Object.assign({}, w2, w); w.totalStart = w2.totalStart; w.totalNow = w2.totalNow; w.thisStart = w2.thisStart; }
    var RD = function (from, to, drop) { return '<b data-roll="' + to + '" data-from="' + from + '"' + (drop ? ' data-drop="' + drop + '"' : '') + '>' + money(to) + '</b>'; };
    var before = w.totalNow + (w.thisStart > 0 ? w.thisStart : 0);
    return (w.totalStart > 0 ? '<div class="mny-wintot"><div><span>All your debt</span><div class="mny-wintotn"><s>' + money(w.totalStart) + '</s> → ' + RD(Math.max(before, w.totalNow), w.totalNow, before > w.totalNow ? '−' + money(before - w.totalNow) : '') + '</div><small>' + (w.totalNow > 0 ? money(w.totalStart - w.totalNow) + ' gone since you started' : 'all of it, gone 🥳') + '</small></div>' +
        (w.thisStart > 0 ? '<div><span>' + esc(d.name || 'This debt') + '</span><div class="mny-wintotn sm"><s>' + money(w.thisStart) + '</s> → ' + RD(w.thisStart, 0) + '</div><small>when you added it → now</small></div>' : '') + '</div>' : '') +
      '<div class="mny-winsts">' +
      (w.saved ? st('Interest you saved', R(w.saved, '≈ '), 'paid off ' + moYr(w.sooner) + ' sooner than minimums only', 'big') : w.sooner ? st('Sooner than minimums only', '<b>' + moYr(w.sooner) + '</b>', '', 'big') : w.never ? st('Minimums only', '<b>never</b>', 'it would never have been paid off', 'big') : '') +
      (w.paid > 0 ? st('You paid', R(Math.round(w.paid)), 'over ' + moYr(w.months)) : st('Paid off', '<b>✓ $0 left</b>', '')) +
      (w.perMonth >= 1 ? st('Interest it was costing', R(Math.round(w.perMonth), '≈ ', '/mo'), 'not anymore') : '') +
      (w.freed > 0 ? st('Freed up', R(Math.round(w.freed), '+', '/mo'), w.next && D.rollover !== false ? 'now rolling into ' + esc(w.next) : '') : '') + '</div>' +
      (w.next ? '<div class="mny-winnext">Next up: <b>' + esc(w.next) + '</b>' + (w.nextBy ? ', on track to be gone by <b>' + ymNice(w.nextBy) + '</b>' : '') + '.</div>' : '<div class="mny-winnext"><b>That was your last debt. You’re debt-free! 🥳</b></div>') +
      (w.allPaid > 0 ? '<div class="mny-winbar"><span style="width:' + Math.max(1.5, Math.min(100, w.pct)) + '%"></span></div><div class="mny-sm">' + (w.pct >= 1 ? R(w.pct, '', '', 'pct') : '<b>under 1%</b>') + ' of your debt paid off since you started logging payments · ' + money(w.allPaid) + ' total</div>' : '');
  }
  function winCards() {
    return D.debts.filter(function (d) { return num(d.balance) <= 0 && d.paidOff && !d.winHidden && (P(today()) - P(d.paidOff)) / 864e5 <= 14; }).map(function (d) {
      var w = d.win || winStats(d);
      return '<div class="mny-card mny-wincard" data-winid="' + d.id + '"><div class="mny-winh"><span class="mny-winemo">🎉</span><div><b>' + esc(d.name || 'A debt') + ' is paid off!</b><div class="mny-sm">' + short(d.paidOff) + ', ' + P(d.paidOff).getFullYear() + ' · debt ' + w.nth + ' of ' + w.total + ' gone</div></div>' +
        (API.editable ? '<button type="button" class="mny-del" data-winhide="' + d.id + '" aria-label="Close">✕</button>' : '') + '</div>' + winBody(d) + '</div>';
    }).join('');
  }
  /* one short burst of confetti (skipped in calm mode or when the device asks for less motion) */
  function confetti() {
    try {
      if (document.body.classList.contains('calm') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
      var c = document.createElement('canvas'), x = c.getContext('2d'), W = c.width = innerWidth, H = c.height = innerHeight;
      c.setAttribute('aria-hidden', 'true'); c.className = 'mny-confetti'; c.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:99999'; document.body.appendChild(c);
      var cols = ['#ec4899', '#8b5cf6', '#3b82f6', '#22c55e', '#facc15', '#f97316', '#ef4444', '#14b8a6'], ps = [], N = Math.min(800, Math.round(W * H / 1700)), R = Math.hypot(W, H) / 2;
      /* one big burst from the middle that reaches every corner, then drifts down */
      /* a classic splash: shoots up and out from the middle at mixed speeds, then rains down */
      for (var i = 0; i < N; i++) { var a = -Math.PI / 2 + (Math.random() - .5) * Math.PI * 1.25, sp = Math.sqrt(H) * (.25 + .95 * Math.pow(Math.random(), .8)) * 1.05; ps.push({ x: W / 2 + (Math.random() - .5) * 40, y: H * .55 + (Math.random() - .5) * 30, vx: Math.cos(a) * sp * (W / H > 1.2 ? 1.5 : 1), vy: Math.sin(a) * sp, s: 8 + Math.random() * 10, r: Math.random() * 6.28, vr: (Math.random() - .5) * .35, c: cols[i % cols.length], round: i % 5 === 0, dl: Math.random() * 6 }); }
      var t0 = performance.now(), DUR = 4000;
      (function f(t) {
        var k = (t - t0) / DUR; x.clearRect(0, 0, W, H);
        ps.forEach(function (p) { if (p.dl > 0) { p.dl--; return; } p.vx *= .975; p.vy = p.vy * .975 + .32; if (p.vy > 4.5) p.vy = 4.5 + (p.vy - 4.5) * .5; p.x += p.vx + Math.sin((t - t0) / 260 + p.r) * .6; p.y += p.vy; p.r += p.vr; if (p.y > H + 20) return; x.save(); x.globalAlpha = k > .75 ? Math.max(0, (1 - k) / .25) : 1; x.translate(p.x, p.y); x.rotate(p.r); x.fillStyle = p.c; if (p.round) { x.beginPath(); x.arc(0, 0, p.s / 3, 0, 6.28); x.fill(); } else x.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); x.restore(); });
        if (k < 1) requestAnimationFrame(f); else c.remove();
      })(t0);
    } catch (e) {}
  }
  /* the moment a debt hits $0: a pop-up in the middle of the screen with its stats */
  function winPopup(d) {
    try {
      ensureCss(); var old = document.querySelector('.mny-winpop'); if (old) old.remove();
      var ov = document.createElement('div'); ov.className = 'mny-winpop'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', (d.name || 'A debt') + ' is paid off');
      var w = d.win || winStats(d);
      ov.innerHTML = '<div class="mny mny-winpopc" data-winid="pop-' + d.id + '-' + Date.now() + '"><div class="mny-winh"><span class="mny-winemo">🎉</span><div><b>' + esc(d.name || 'A debt') + ' is paid off!</b><div class="mny-sm">' + short(d.paidOff) + ', ' + P(d.paidOff).getFullYear() + ' · debt ' + w.nth + ' of ' + w.total + ' gone</div></div></div>' +
        winBody(d) + '<button type="button" class="mny-winok">Yay! 🎉</button></div>';
      document.body.appendChild(ov);
      var close = function () { ov.remove(); document.removeEventListener('keydown', esck, true); };
      var esck = function (e) { if (e.key === 'Escape') close(); };
      ov.addEventListener('click', function (e) { if (e.target === ov || e.target.closest('.mny-winok')) close(); });
      document.addEventListener('keydown', esck, true);
      setTimeout(function () { var b = ov.querySelector('.mny-winok'); if (b) b.focus(); rollIn(ov); }, 30);
    } catch (e) {}
  }
  /* numbers on a new win card count up once */
  var rolled = {};
  function rollIn(scope) {
    if (!root && !scope) return;
    var calm = document.body.classList.contains('calm') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    [].forEach.call((scope || root).querySelectorAll('[data-winid]'), function (card) {
      var id = card.getAttribute('data-winid'); if (rolled[id]) return; rolled[id] = 1; if (calm) return;
      [].forEach.call(card.querySelectorAll('[data-roll]'), function (el, ix) {
        var to = +el.getAttribute('data-roll'), from = +(el.getAttribute('data-from') || 0), fmt = el.getAttribute('data-fmt'), pre = el.getAttribute('data-pre') || '', suf = el.getAttribute('data-suf') || '', t0 = performance.now() + 350 + ix * 150, D = el.hasAttribute('data-from') ? 2400 : 1600;
        var show = function (v) { el.textContent = pre + (fmt === 'pct' ? Math.round(v) + '%' : money(Math.round(v))) + suf; };
        show(from);
        (function f(t) { if (!el.isConnected) return; var k = Math.min(1, Math.max(0, (t - t0) / D)), e = 1 - Math.pow(1 - k, 3); show(from + (to - from) * e); if (k < 1) requestAnimationFrame(f); else if (el.getAttribute('data-drop')) { var bd = document.createElement('span'); bd.className = 'mny-drop'; bd.textContent = el.getAttribute('data-drop'); el.parentNode.appendChild(bd); } })(performance.now());
      });
    });
  }
  function markPaidOff(d) { d.balance = '0'; d.paidOff = today(); d.winHidden = false; d.win = winStats(d); setTimeout(function () { winPopup(d); confetti(); }, 60); }
  function paidSoFar() { return D.debts.reduce(function (a, d) { return a + (d.payments || []).reduce(function (b, x) { return b + num(x.a); }, 0); }, 0); }
  function logOwner(gid) { if (gid === 'cushion') return D.cushion; if (gid.indexOf('ev:') === 0) return findIn('events', gid.slice(3)); return findIn('goals', gid); }
  function logHtml(gid, o) {
    var lg = (o && o.log) || []; if (!lg.length) return '';
    var rows = lg.map(function (x, ix) { return { x: x, ix: ix }; }).slice(-5).reverse();
    return '<div class="mny-glog"><span class="mny-sm">Recent:</span>' + rows.map(function (r) { return '<span class="mny-glogi ' + (r.x.a >= 0 ? 'pos' : 'neg') + '">' + (r.x.a >= 0 ? '+' : '−') + money(Math.abs(r.x.a)) + ' <em>' + short(r.x.d) + '</em>' + (API.editable ? '<button type="button" data-glogdel="' + gid + '#' + r.ix + '" title="Remove this entry (undo it)" aria-label="Remove">✕</button>' : '') + '</span>'; }).join('') + '</div>';
  }
  function flash(el) { el.classList.remove('mny-flash'); void el.offsetWidth; el.classList.add('mny-flash'); setTimeout(function () { el.classList.remove('mny-flash'); }, 1800); }
  function togglePaid(key, ask) {
    if (!API.editable) return; var wasPaid = !!D.paid[key];
    if (wasPaid) delete D.paid[key]; else D.paid[key] = today();
    var dm = /^d-(.+?):(\d{4}-\d{2}-\d{2})$/.exec(key), dd = dm && findIn('debts', dm[1]);
    if (dd) {
      if (wasPaid) { var made = (dd.payments || []).filter(function (x) { return x.key === key; })[0]; if (made) { unpayDebt(dd, made.id); API.toast('Put ' + money(num(made.a)) + ' back on ' + (dd.name || 'that debt')); } if (lowerAsk && lowerAsk.key === key) lowerAsk = null; }
      else if (ask) { var amt0 = 0; dues(dm[2], dm[2]).forEach(function (o) { if (o.key === key) amt0 = o.amount; }); lowerAsk = { key: key, id: dd.id, amt: amt0 || num(dd.min) }; }
    }
    save(); draw();
  }

  /* ---------------- input handling ---------------- */
  function findIn(list, id) { return D[list].filter(function (x) { return x.id === id; })[0]; }
  var LIST = { inc: 'incomes', bill: 'bills', debt: 'debts', side: 'side', src: 'sources', goal: 'goals', car: 'cars' };
  function onInput(e) {
    var el = e.target, k = el.getAttribute && el.getAttribute('data-k'), id, v;
    var wrap = el.closest && el.closest('.mny-dsel');
    if (wrap) {
      if (e.type !== 'change' || !API.editable) return;
      var dv = dselValue(wrap); if (dv === null) return;           /* wait until month, day and year are all picked */
      k = wrap.getAttribute('data-dk'); id = wrap.getAttribute('data-id'); v = dv;
    } else {
      if (!k || !API.editable) return;
      id = el.getAttribute('data-id'); v = el.type === 'checkbox' ? el.checked : el.value;
    }
    if (k === 'car.mpg' && el.tagName === 'SELECT' && !v) return;
    if (k === 'extra') D.extra = num(v);
    else if (k === 'rollover') D.rollover = !!v;
    else if (k === 'taxRate') D.taxRate = Math.max(0, Math.min(60, num(v)));
    else if (k === 'showOnToday') D.showOnToday = !!v;
    else if (k === 'cgoal' || k === 'cush.target') D.cushion.goal = num(v);
    else if (k === 'cush.monthly') D.cushion.monthly = num(v);
    else if (k.indexOf('ev.') === 0) { var ev0 = findIn('events', id); if (!ev0) return; ev0[k.slice(3)] = v; }
    else if (k.indexOf('dp.') === 0) { var dpi = id.split('|'), dd = findIn('debts', dpi[0]); if (!dd) return; var pq = (dd.promos || []).filter(function (x) { return x.id === dpi[1]; })[0]; if (!pq) return; pq[k.slice(3)] = v; }
    else if (k === 'gasPrice') D.gasPrice = v;
    else if (k.indexOf('cui.') === 0) { var cp = id.split('|'), ci = cuRec(cp[0]).items.filter(function (x) { return x.id === cp[1]; })[0]; if (!ci) return; ci[k.slice(4)] = v; }
    else if (k.indexOf('cu.') === 0) { cuRec(id)[k.slice(3)] = v; }
    else if (k.indexOf('evp.') === 0) { var pp = id.split('|'), evq = findIn('events', pp[0]), itq = evq && (evq.items || []).filter(function (x) { return x.id === pp[1]; })[0], pq0 = itq && (itq.parts || []).filter(function (x) { return x.id === pp[2]; })[0]; if (!pq0) return; if (k === 'evp.per') pq0.per = v ? 'guest' : ''; else pq0[k.slice(4)] = v; }
    else if (k.indexOf('evi.') === 0) { var ids = id.split('|'), ev1 = findIn('events', ids[0]); if (!ev1) return; var it0 = (ev1.items || []).filter(function (x) { return x.id === ids[1]; })[0]; if (!it0) return; it0[k.slice(4)] = v; }
    else { var parts = k.split('.'), item = findIn(LIST[parts[0]], id); if (!item) return; var before = item[parts[1]]; item[parts[1]] = v;
      /* typing 0 on a debt counts what was left as your final payment, so the paid-off stats add up */
      if (k === 'debt.balance' && num(v) > 0 && !(item.payments || []).length && !item.paidOff) item.startBal = num(v);   /* still setting it up: this is where it starts */
      if (k === 'debt.balance' && String(v).trim() !== '' && num(v) <= 0 && num(before) > 0 && !item.paidOff) item.payments = (item.payments || []).concat({ id: uid(), d: today(), a: Math.round(num(before) * 100) / 100, key: 'typed0' }).slice(-120); if (k === 'debt.balance') { item.balAt = today(); if (num(v) > 0) { item.paidOff = ''; item.win = null; } else if (String(v).trim() !== '' && !item.paidOff && num(before) > 0) { markPaidOff(item); API.toast('🎉 ' + (item.name || 'That debt') + ' is paid off!'); } } }
    save();
    /* redraw on change (not every keystroke) so numbers and plans update */
    /* date boxes: don't redraw while you're still typing the date (it would reset the year) - wait until you leave the box */
    if (el.type === 'date') { pendingDraw = true; return; }
    if (wrap) { drawSoon(); return; }
    if (e.type === 'change' || el.tagName === 'SELECT' || el.type === 'checkbox') drawSoon();   /* after focus moves, so Tab still works */
  }
  var pendingDraw = false;
  function onFocusOut(e) {
    if (pendingDraw && e.target && e.target.type === 'date') { pendingDraw = false; setTimeout(draw, 0); }
  }
  /* moved on from a just-added payout line (clicked or tabbed somewhere else): let it slot into place by date */
  function settleFresh(e) {
    var ids = Object.keys(fresh); if (!ids.length || !root) return;
    var t = e.target, moved = ids.filter(function (id) {
      var el = root.querySelector('.mny-row.payout [data-id="' + id + '"], .mny-debt[data-row="' + id + '"]'), row = el && (el.closest('.mny-debt') || el.closest('.mny-row.payout'));
      return !row || !(t && row.contains(t));
    });
    if (moved.length) { moved.forEach(function (id) { delete fresh[id]; }); if (ptrDown) settlePending = true; else setTimeout(draw, 0); }
  }
  /* while the mouse/finger is down, wait: redrawing now would swallow the click (e.g. on “+ Add another payout”) */
  var ptrDown = false, settlePending = false;
  function drawSoon() { if (ptrDown) settlePending = true; else setTimeout(draw, 0); }
  document.addEventListener('pointerdown', function (e) { ptrDown = true; settleFresh(e); }, true);
  document.addEventListener('focusin', settleFresh, true);
  function ptrUp() { ptrDown = false; if (settlePending) { settlePending = false; setTimeout(draw, 0); } }
  document.addEventListener('pointerup', ptrUp, true); document.addEventListener('pointercancel', ptrUp, true);
  function onClick(e) {
    var t;
    if ((t = e.target.closest('[data-dclr]')) && API.editable) {
      var ck = t.getAttribute('data-dclr'), cid = t.getAttribute('data-id');
      onInput({ type: 'change', target: { getAttribute: function (n) { return n === 'data-k' ? ck : n === 'data-id' ? cid : null; }, value: '', type: 'text', tagName: 'INPUT', closest: function () { return null; } } });
      return;
    }
    if ((t = e.target.closest('[data-tip]'))) { var k = t.getAttribute('data-tip'); tip = (k && tip !== k) ? k : null; draw(); return; }
    if ((t = e.target.closest('[data-tab]'))) { e.preventDefault(); tab = t.getAttribute('data-tab'); tip = null; draw(); return; }
    if ((t = e.target.closest('[data-jump]'))) { var je = root.querySelector('#' + t.getAttribute('data-jump')); if (je) { je.scrollIntoView({ behavior: 'smooth', block: 'start' }); flash(je); } return; }
    if ((t = e.target.closest('[data-goedit]'))) {
      var ge = t.getAttribute('data-goedit').split(':'); if (tab !== ge[0] || settlePending) { settlePending = false; tab = ge[0]; draw(); }
      var row = root.querySelector('[data-row="' + ge[1] + '"]'); if (row) { row.scrollIntoView({ behavior: 'smooth', block: 'center' }); flash(row); var f0 = row.querySelector('input'); if (f0) setTimeout(function () { f0.focus({ preventScroll: true }); }, 350); }
      return;
    }
    if (!API.editable) return;
    if ((t = e.target.closest('[data-step]'))) {
      var s = t.getAttribute('data-step');
      if (s === 'done') { D.setupDone = true; if (!D.since) D.since = today(); tab = 'month'; save(); API.toast('All set! Here’s your month.'); }
      else { step = +s; if (step === 1 && D.setupDone) D.setupDone = false; }
      draw(); return;
    }
    if ((t = e.target.closest('[data-addrow]'))) {
      var L = t.getAttribute('data-addrow'), row = { id: uid() };
      if (L === 'incomes') { row.freq = 'biweekly'; row.who = D.incomes.length ? '' : 'My paycheck'; }
      if (L === 'bills') row.freq = 'monthly';
      if (L === 'side') { row.date = t.getAttribute('data-past') ? today().slice(0, 4) + '-01-01' : today(); if (t.getAttribute('data-past')) row.early = true; if (D.sources.length) row.src = D.sources[0].id; }
      if (L === 'sources') row.name = '';
      if (L === 'goals') { row.name = ''; row.saved = 0; }
      if (L === 'events') { row.name = ''; row.saved = 0; row.items = []; }
      if (L === 'bills' || L === 'debts') row.added = today();
      if (L === 'debts') row.promos = [];
      if (L === 'cars') { row.name = ''; row.per = 'week'; }
      if (L === 'side' || L === 'debts') fresh[row.id] = ++freshN;
      D[L].push(row); save(); draw();
      var f = root.querySelector('[data-id="' + row.id + '"]:not([type=date])'); if (f) f.focus(); return;
    }
    if ((t = e.target.closest('[data-addpromo]'))) { var dpa = findIn('debts', t.getAttribute('data-addpromo')); if (!dpa) return; dpa.promos = dpa.promos || []; var npq = { id: uid(), amount: '', by: '' }; dpa.promos.push(npq); save(); draw(); var pf = root.querySelector('[data-id="' + dpa.id + '|' + npq.id + '"]'); if (pf) pf.focus(); return; }
    if ((t = e.target.closest('[data-delpromo]'))) { var dpr = t.getAttribute('data-delpromo').split('|'), dpd = findIn('debts', dpr[0]); if (!dpd) return; dpd.promos = (dpd.promos || []).filter(function (x) { return x.id !== dpr[1]; }); save(); draw(); return; }
    if ((t = e.target.closest('[data-additem]'))) {
      var eva = findIn('events', t.getAttribute('data-additem')); if (!eva) return; eva.items = eva.items || []; var ni = { id: uid(), name: '', cost: '', paid: false }; eva.items.push(ni); save(); draw();
      var nf = root.querySelector('[data-id="' + eva.id + '|' + ni.id + '"]'); if (nf) nf.focus(); return;
    }
    if ((t = e.target.closest('[data-evbreak]'))) { var bk = t.getAttribute('data-evbreak'), bp = bk.split('|'), be = findIn('events', bp[0]), bi = be && (be.items || []).filter(function (x) { return x.id === bp[1]; })[0]; if (!bi) return;
      bi.parts = [{ id: uid(), name: '', qty: '1', each: bi.cost || '', per: '' }]; evOpen[bk] = true; save(); draw(); var pf = root.querySelector('[data-k="evp.name"][data-id="' + bk + '|' + bi.parts[0].id + '"]'); if (pf) pf.focus(); return; }
    if ((t = e.target.closest('[data-evfold]'))) { var fk = t.getAttribute('data-evfold'); evOpen[fk] = evOpen[fk] === false; draw(); return; }
    if ((t = e.target.closest('[data-evpadd]'))) { var ak = t.getAttribute('data-evpadd'), ap = ak.split('|'), ae = findIn('events', ap[0]), ai = ae && (ae.items || []).filter(function (x) { return x.id === ap[1]; })[0]; if (!ai) return;
      var nq = { id: uid(), name: '', qty: '', each: '', per: '' }; ai.parts = (ai.parts || []).concat(nq); save(); draw(); var qf = root.querySelector('[data-k="evp.name"][data-id="' + ak + '|' + nq.id + '"]'); if (qf) qf.focus(); return; }
    if ((t = e.target.closest('[data-evpdel]'))) { var dk = t.getAttribute('data-evpdel').split('|'), de = findIn('events', dk[0]), di2 = de && (de.items || []).filter(function (x) { return x.id === dk[1]; })[0]; if (!di2) return;
      var last = (di2.parts || []).length === 1 ? di2.parts[0] : null; di2.parts = (di2.parts || []).filter(function (x) { return x.id !== dk[2]; });
      if (!di2.parts.length) { di2.cost = last ? String(Math.round(partTotal(last, de) * 100) / 100 || '') : di2.cost; delete di2.parts; }   /* back to one line, keeping its amount */
      save(); draw(); return; }
    if ((t = e.target.closest('[data-delitem]'))) {
      var pr = t.getAttribute('data-delitem').split('|'), evd = findIn('events', pr[0]); if (!evd) return;
      evd.items = (evd.items || []).filter(function (x) { return x.id !== pr[1]; }); save(); draw(); return;
    }
    if ((t = e.target.closest('[data-del]'))) {
      var L2 = t.getAttribute('data-del'), id = t.getAttribute('data-id'), it = findIn(L2, id), ix = D[L2].indexOf(it);
      if (ix < 0) return;
      if (L2 === 'events' && ((it.items || []).length || num(it.saved)) && !window.confirm('Remove “' + (it.name || 'this event') + '” and its whole cost list?')) return;
      D[L2].splice(ix, 1); save(); draw();
      API.toast('Removed. Changed your mind? Add it again.');
      return;
    }
    if ((t = e.target.closest('[data-paid]'))) { togglePaid(t.getAttribute('data-paid'), true); return; }
    if ((t = e.target.closest('[data-lower]'))) { answerLower(t); return; }
    if ((t = e.target.closest('[data-debtpay]'))) { var dpid = t.getAttribute('data-debtpay'), dpd2 = findIn('debts', dpid), dpi2 = root.querySelector('.mny-payin[data-for="' + dpid + '"]'), dpa2 = num(dpi2 && dpi2.value); if (!dpd2) return; if (!dpa2 && dpi2 && String(dpi2.value).trim() === '') dpa2 = num(dpd2.min); if (!dpa2) { dpi2 && dpi2.focus(); return; } payDebt(dpd2, dpa2, ''); save(); draw(); return; }
    if ((t = e.target.closest('[data-unpay]'))) { var up = t.getAttribute('data-unpay').split('|'), upd = findIn('debts', up[0]); if (!upd) return; unpayDebt(upd, up[1]); save(); draw(); API.toast('Undid that payment'); return; }
    if ((t = e.target.closest('[data-style]'))) { D.style = t.getAttribute('data-style'); save(); draw(); return; }
    if ((t = e.target.closest('[data-winhide]'))) { var wd = findIn('debts', t.getAttribute('data-winhide')); if (wd) { wd.winHidden = true; save(); draw(); } return; }
    if ((t = e.target.closest('[data-irs]'))) { var di = findIn('debts', t.getAttribute('data-irs')); if (di) { di.kind = 'irs'; if (!di.irsPen) di.irsPen = '0.25'; save(); draw(); } return; }
    if ((t = e.target.closest('[data-irsno]'))) { var dn = findIn('debts', t.getAttribute('data-irsno')); if (dn) { dn.kind = 'other'; save(); draw(); } return; }
    if ((t = e.target.closest('[data-hidemoved]'))) { hideMoved = !!t.checked; draw(); return; }
    if ((t = e.target.closest('[data-cuadd]'))) { var cy = t.getAttribute('data-cuadd'), nci = { id: uid(), label: '', amount: '', rate: '' }; cuRec(cy).items.push(nci); save(); draw(); var cf = root.querySelector('[data-id="' + cy + '|' + nci.id + '"]'); if (cf) cf.focus(); return; }
    if ((t = e.target.closest('[data-cudel]'))) { var cd = t.getAttribute('data-cudel').split('|'), cr = cuRec(cd[0]); cr.items = cr.items.filter(function (x) { return x.id !== cd[1]; }); save(); draw(); return; }
    if ((t = e.target.closest('[data-payedit]'))) { var pk = t.getAttribute('data-payedit'); payEdit = payEdit === pk ? '' : pk; draw(); var pi = root.querySelector('#mny-payov'); if (pi) { pi.focus(); pi.select(); } return; }
    if ((t = e.target.closest('[data-paycancel]'))) { payEdit = ''; draw(); return; }
    if ((t = e.target.closest('[data-paysave]'))) { var pv = root.querySelector('#mny-payov'), pk2 = t.getAttribute('data-paysave'); if (!pv || String(pv.value).trim() === '') return; D.payOver[pk2] = String(num(pv.value)); payEdit = ''; save(); draw(); API.toast('Changed just this paycheck'); return; }
    if ((t = e.target.closest('[data-payreset]'))) { delete D.payOver[t.getAttribute('data-payreset')]; payEdit = ''; save(); draw(); return; }
    if ((t = e.target.closest('[data-glogdel]'))) {
      var lp = t.getAttribute('data-glogdel').split('#'), lo = logOwner(lp[0]); if (!lo) return; var lg = lo.log || [], li = +lp[1], le = lg[li]; if (!le) return;
      lo.saved = Math.max(0, num(lo.saved) - num(le.a)); lg.splice(li, 1); save(); draw(); API.toast('Removed that entry'); return;
    }
    if ((t = e.target.closest('[data-gadd]'))) {
      var gid = t.getAttribute('data-gadd'), gi = root.querySelector('.mny-gadd[data-for="' + gid + '"]'), ga = num(gi && gi.value) * (+t.getAttribute('data-dir'));
      if (!ga) { gi && gi.focus(); return; }
      var go = logOwner(gid); if (!go) return; var before = num(go.saved); go.saved = Math.max(0, before + ga);
      go.log = (go.log || []).concat({ d: today(), a: Math.round((go.saved - before) * 100) / 100 }).slice(-60);
      save(); draw(); API.toast(ga > 0 ? 'Added ' + money(ga) + ' 🎉' : 'Took out ' + money(-ga)); return;
    }
    if ((t = e.target.closest('[data-cushion]'))) {
      var inp = root.querySelector('#mny-cadd'), amt = num(inp && inp.value); if (!amt) { inp && inp.focus(); return; }
      D.cushion.saved = Math.max(0, num(D.cushion.saved) + (t.getAttribute('data-cushion') === 'add' ? amt : -amt)); save(); draw(); return;
    }
  }

  /* ---------------- styles ---------------- */
  var CSS = '' +
    '.mny{display:flex;flex-direction:column;gap:14px;padding-bottom:30px}' +
    '.mny-hrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.mny-hrow h3{margin:0}.mny-hrow .grow{flex:1}' +
    '.mny-jump{border:1px solid var(--line);background:var(--surface);border-radius:999px;padding:4px 11px;font:inherit;font-size:12.5px;font-weight:600;color:var(--accent);cursor:pointer}.mny-jump:hover{background:var(--surface-2)}' +
    '.mny-goedit{all:unset;cursor:pointer;border-bottom:1px dashed transparent}.mny-goedit:hover{border-bottom-color:currentColor;color:var(--accent)}' +
    '.mny-flash{box-shadow:0 0 0 3px var(--accent-soft,rgba(139,92,246,.25));border-radius:10px;transition:box-shadow .3s}' +
    '.mny-promo{margin:10px 0;padding:10px 12px;border-radius:10px;background:color-mix(in srgb,#f59e0b 10%,var(--surface));font-size:13.5px}.mny-promo ul{margin:6px 0;padding-left:18px}.mny-promo li{margin:3px 0}.mny-promo li.neg{color:var(--red)}' +
    '.mny-promos{display:flex;flex-direction:column;gap:6px;margin:8px 0;padding:8px 10px;border-radius:8px;background:var(--surface-2)}' +
    '.mny-due.gasrow .nm{color:var(--muted)}' +
    '.mny-row.debt .mny-cur input{min-width:84px}' +
    '.mny-hero{border-radius:18px;padding:20px 22px;background:var(--grad-soft);border:1px solid var(--line)}' +
    '.mny-hero b{display:block;font-family:var(--font-head);font-size:21px;margin-bottom:4px}.mny-hero p{margin:0;color:var(--muted)}' +
    '.mny-card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:16px 18px;box-shadow:var(--shadow)}' +
    '.mny-card h3{margin:0 0 8px;font-family:var(--font-head);font-size:19px;display:flex;align-items:center;gap:6px}' +
    '.mny-p{margin:0 0 10px;color:var(--muted);font-size:13.5px;line-height:1.5}' +
    '.mny-step{font-size:11.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--accent);margin-bottom:6px}' +
    '.mny-tabs{display:flex;gap:4px;flex-wrap:wrap;background:var(--surface-2);border-radius:12px;padding:3px;align-self:flex-start;max-width:100%}' +
    '.mny-tabs{position:sticky;top:-4px;z-index:6;box-shadow:0 0 0 6px var(--bg),0 6px 16px -6px rgba(0,0,0,.18)}' +
    '.mny-tabs button{padding:7px 13px;border-radius:9px;font-size:13px;font-weight:600;color:var(--muted)}' +
    '.mny-tabs button.on{background:var(--surface);color:var(--text);box-shadow:var(--shadow)}' +
    '.mny-rows{display:flex;flex-direction:column;gap:8px}' +
    '.mny-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.mny-row.center{justify-content:center}' +
    '.mny input:not([type=checkbox]),.mny select{border:1px solid var(--line-2);background:var(--surface);color:var(--text);border-radius:9px;padding:8px 10px;font-size:14px;min-width:0;font-family:inherit}' +
    '.mny input:focus,.mny select:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}' +
    '.mny-row.inc>input:first-child,.mny-row.bill>input:first-child,.mny-row.debt>input:first-child{flex:1 1 180px}' +
    '.mny-notes{flex:1 1 200px}' +
    '.mny-rows:has(.payout){container-type:inline-size}' +
    '.mny-wincard{border-color:color-mix(in srgb,var(--green,#22c55e) 45%,var(--line))}.mny-winh{display:flex;align-items:center;gap:10px}.mny-winh b{font-size:16px}.mny-winh .mny-del{margin-left:auto}.mny-winemo{font-size:28px}.mny-winh .mny-sm{display:block;margin-top:2px}' +
    '.mny-winsts{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin:12px 0 10px}.mny-winst{background:var(--surface-2);border-radius:10px;padding:9px 12px;display:flex;flex-direction:column;gap:1px}.mny-winst span{font-size:12px;color:var(--muted)}.mny-winst b{font-size:18px}.mny-winst small{font-size:12px;color:var(--muted)}.mny-winpop{position:fixed;inset:0;z-index:99990;background:rgba(20,12,30,.45);display:flex;align-items:center;justify-content:center;padding:18px;overflow:auto}.mny-winpopc{background:var(--surface,#fff);color:var(--text);border-radius:18px;padding:20px 22px;width:min(720px,100%);box-shadow:0 30px 80px rgba(0,0,0,.35);max-height:calc(100vh - 36px);overflow:auto}.mny-winpopc .mny-winh b{font-size:20px}.mny-winok{display:block;margin:14px auto 0;border:0;border-radius:12px;padding:11px 28px;font-size:15px;font-weight:700;color:#fff;background:linear-gradient(90deg,#ec4899,#8b5cf6,#3b82f6);cursor:pointer}.mny-wintot{display:flex;gap:10px;flex-wrap:wrap;margin:12px 0 0}.mny-wintot>div{flex:1 1 220px;border:1px solid var(--line);border-radius:10px;padding:9px 12px}.mny-wintot span{font-size:12px;color:var(--muted)}.mny-wintot small{display:block;font-size:12px;color:var(--muted)}.mny-wintotn{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}.mny-wintotn.sm{font-size:18px}.mny-drop{display:inline-block;margin-left:8px;font-size:14px;font-weight:700;padding:2px 8px;border-radius:999px;vertical-align:middle;background:color-mix(in srgb,var(--green,#22c55e) 18%,var(--surface));color:color-mix(in srgb,var(--green,#16a34a) 80%,var(--text));animation:mnyDrop .5s ease-out}@keyframes mnyDrop{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}.mny-wintotn s{color:var(--muted);font-weight:500;text-decoration-thickness:2px}.mny-winst.big{background:color-mix(in srgb,var(--green,#22c55e) 14%,var(--surface-2))}.mny-winst.big b{font-size:24px;color:color-mix(in srgb,var(--green,#16a34a) 75%,var(--text))}.mny-winst b{font-variant-numeric:tabular-nums}' +
    '.mny-winnext{font-size:14px;margin-bottom:8px}.mny-winbar{height:8px;border-radius:5px;background:var(--surface-2);overflow:hidden;margin-bottom:4px}.mny-winbar span{display:block;height:100%;background:var(--green,#22c55e);border-radius:5px}' +
    'details.mny-wonrow summary{cursor:pointer;list-style:none;padding:3px 0}details.mny-wonrow summary::-webkit-details-marker{display:none}details.mny-wonrow[open]{padding-bottom:8px}' +
    '.mny-irs{margin:6px 0 2px;padding:8px 10px;border-radius:10px;background:var(--surface-2)}.mny-irsnote{font-size:13px;color:var(--muted);margin-top:6px;line-height:1.5}.mny-irsnote b{color:var(--text)}.mny-irs .mny-cur input{width:110px}.mny-irsask{margin:6px 0;font-size:13px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}.mny-link-btn{background:none;border:0;color:var(--muted);text-decoration:underline;cursor:pointer;font-size:13px}' +
    '.mny-row.payout.moved>:not(.mny-chk):not(.mny-del){opacity:.55}.mny-older{margin-top:10px}.mny-older summary{cursor:pointer;font-size:13px;color:var(--muted)}' +
    '.mny-row.payout{display:grid;grid-template-columns:auto minmax(140px,1fr) 118px auto auto 32px;grid-template-areas:"date from amt rate moved del" "aside aside aside aside aside aside";gap:6px 8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)}' +
    '.mny-row.payout:last-of-type{border-bottom:0}' +
    '.mny-row.payout .mny-dsel{grid-area:date}.mny-row.payout .mny-from{grid-area:from;display:flex;gap:6px;min-width:0}.mny-row.payout .mny-from>*{flex:1 1 0;min-width:0}' +
    '.mny-row.payout .mny-cur{grid-area:amt}.mny-row.payout .mny-cur input{width:100%}.mny-row.payout .mny-ratein{grid-area:rate}.mny-row.payout .mny-aside{grid-area:aside;white-space:nowrap;padding-left:2px}' +
    '.mny-row.payout .mny-chk{grid-area:moved;white-space:nowrap}.mny-row.payout .mny-del{grid-area:del}' +
    '@container (max-width:820px){.mny-row.payout{grid-template-columns:auto 1fr auto;grid-template-areas:"date date del" "from from from" "amt rate rate" "aside aside aside" "moved moved moved"}.mny-row.payout .mny-del{justify-self:end}.mny-row.payout .mny-cur{width:118px}}' +
    '.mny-cur{position:relative;display:inline-flex}.mny-cur::before{content:"$";position:absolute;left:9px;top:50%;transform:translateY(-50%);color:var(--muted);font-size:14px;pointer-events:none}.mny-cur input{padding-left:20px!important;width:110px}' +
    '.mny-sm{font-size:12.5px;color:var(--muted);display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}.mny-sm input{width:64px}.mny-sm input[type=date]{width:auto}' +
    '.mny-pct{width:64px}.mny-lbl{font-size:13px;font-weight:600;min-width:120px;display:inline-flex;align-items:center;gap:4px}' +
    '.mny-chk{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)}.mny-chk.big{font-size:14px;color:var(--text);margin-bottom:10px}' +
    '.mny-del{width:30px;height:30px;border-radius:8px;color:var(--faint)}.mny-del:hover{background:var(--surface-2);color:var(--red)}' +
    '.mny-add{align-self:flex-start;padding:7px 12px;border-radius:9px;border:1px dashed var(--line-2);color:var(--accent);font-weight:600;font-size:13px}' +
    '.mny-add:hover{background:var(--accent-soft)}' +
    '.mny-empty{color:var(--faint);font-size:13px;padding:4px 0}' +
    '.mny-nav{display:flex;gap:8px;align-items:center;margin-top:16px}.mny-nav .grow,.mny .grow{flex:1}' +
    '.mny-i{width:18px;height:18px;border-radius:50%;font-size:12px;line-height:1;color:var(--accent);display:inline-flex;align-items:center;justify-content:center}' +
    '.mny-tip{background:var(--accent-soft);border:1px solid var(--line);border-radius:12px;padding:10px 12px;font-size:13.5px;line-height:1.5}' +
    '.mny-x{margin-left:6px;font-weight:700;color:var(--accent);font-size:12.5px}' +
    '.mny-sum{display:flex;flex-direction:column;gap:6px;max-width:420px;margin:6px 0 12px}' +
    '.mny-sum>div{display:flex;justify-content:space-between;gap:12px;font-size:15px}.mny-sum>div.sub{font-size:12.5px;color:var(--muted);margin-top:-4px}' +
    '.mny-sum .tot{border-top:1px solid var(--line);padding-top:8px;font-size:17px}.mny-sum .tot span{display:inline-flex;align-items:center;gap:4px}' +
    '.pos{color:#16a34a}.neg{color:var(--red)}' +
    '.mny-bar{display:flex;height:12px;border-radius:999px;overflow:hidden;background:var(--surface-2)}' +
    '.mny-bar span{height:100%}.b1{background:var(--c3)}.b2{background:var(--c1)}.b3{background:var(--c2)}.b4{background:#4ade80}' +
    '.mny-legend{display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--muted);margin-top:6px;align-items:center}.mny-legend i{width:10px;height:10px;border-radius:3px;display:inline-block;margin-right:-6px}' +
    '.mny-warn{background:color-mix(in srgb,var(--red) 10%,transparent);border-radius:10px;padding:8px 10px;font-size:13px;margin:10px 0 0}' +
    '.mny-ideas{margin-top:12px;background:var(--surface-2);border-radius:12px;padding:10px 12px;font-size:13.5px}.mny-ideas ul{margin:6px 0 0;padding-left:18px}' +
    '.mny-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}' +
    '.mny-ring{display:block;margin:4px auto 0;color:var(--text)}' +
    '.mny-due{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--line);font-size:14px}.mny-due:last-child{border-bottom:0}' +
    '.mny-due .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mny-due .dt{font-size:12px;color:var(--muted);white-space:nowrap}' +
    '.mny-due.paid .nm,.mny-due.paid b{opacity:.5;text-decoration:line-through}.mny-due.late .dt{color:var(--red)}' +
    '.mny-ck{width:22px;height:22px;border-radius:7px;border:1.5px solid var(--line-2);display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:800;color:#fff;flex:none}' +
    '.mny-due.paid .mny-ck{background:#22c55e;border-color:#22c55e}' +
    '.mny-pay{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-top:10px}' +
    '.mny-pay-h{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:4px}.mny-pay-h span{font-size:13px;color:var(--muted)}' +
    '.mny-pay.late-box{border-color:color-mix(in srgb,var(--red) 35%,var(--line))}' +
    '.mny-left{text-align:right;font-size:13.5px;margin-top:6px}' +
    '.mny-big{display:flex;flex-direction:column;gap:2px;margin-bottom:10px}.mny-big span{font-size:13px;color:var(--muted)}.mny-big b{font-size:28px;font-family:var(--font-head)}.mny-big em{font-style:normal;font-size:14px}' +
    '.mny-focus{background:var(--accent-soft);border-radius:12px;padding:10px 12px;margin-bottom:12px}.mny-focus p{margin:4px 0 0;font-size:13px;color:var(--muted)}' +
    '.mny-seg{display:inline-flex;gap:2px;padding:2px;border-radius:10px;background:var(--surface-2)}.mny-seg button{padding:6px 12px;border-radius:8px;font-size:13px;font-weight:600;color:var(--muted)}.mny-seg button.on{background:var(--surface);color:var(--text);box-shadow:var(--shadow)}' +
    '.mny-card .mny-row+.mny-row{margin-top:8px}' +
    '.mny-order{margin-top:12px;display:flex;flex-direction:column;gap:6px}.mny-order>div{display:flex;align-items:center;gap:8px;font-size:14px}.mny-order .mny-ordh{font-weight:700;text-transform:uppercase;letter-spacing:.04em;font-size:11px}' +
    '.mny-ordrow{cursor:pointer;border-radius:8px;padding:2px 4px;margin:0 -4px}.mny-ordrow:hover,.mny-ordrow:focus-visible{background:var(--surface-2);outline:none}.mny-order>div.now .n{border-color:color-mix(in srgb,var(--green,#22c55e) 60%,var(--line-2));background:color-mix(in srgb,var(--green,#22c55e) 14%,var(--surface))}.mny-fin{font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--green,#22c55e) 14%,var(--surface-2));color:color-mix(in srgb,var(--green,#16a34a) 80%,var(--text))}' +
    '.mny .mny-link{color:var(--text);font-weight:700;text-decoration:none;padding:1px 8px;border-radius:999px;background:color-mix(in srgb,var(--accent) 16%,var(--surface));border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);white-space:nowrap}.mny .mny-link:hover{background:color-mix(in srgb,var(--accent) 26%,var(--surface))}' +
    '.mny-paidrow{gap:6px}.mny-paidrow .btn.sm{padding:4px 12px}.mny-won{font-weight:700;color:#15803d}' +
    '.mny-lower{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:2px 0 6px 30px;padding:7px 10px;border-radius:9px;background:var(--surface-2);font-size:13px}' +
    '.mny-wins .mny-wonrow{padding:3px 0;font-size:14px}.mny-check{background:color-mix(in srgb,#f59e0b 10%,var(--surface));font-size:13.5px;line-height:1.7}' +
    '.mny .mny-link{font:inherit;cursor:pointer}' +
    '.mny-curow input:first-child{flex:1;min-width:120px}' +
    '.mny-payamt{all:unset;cursor:pointer;border-bottom:1px dashed var(--line)}.mny-payamt:hover{color:var(--accent)}.mny-payamt.changed{color:var(--accent);font-weight:600}.mny-payamt em{font-style:normal;color:var(--muted);font-weight:400}' +
    '.mny-payedit{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:6px 0 8px;padding:8px 10px;border-radius:9px;background:var(--surface-2)}' +
    '.mny-glog{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}.mny-glogi{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:600;padding:2px 4px 2px 9px;border-radius:999px;background:var(--surface-2)}.mny-glogi.pos{color:#15803d}.mny-glogi.neg{color:var(--red)}.mny-glogi em{font-style:normal;font-weight:500;color:var(--muted)}.mny-glogi button{border:0;background:none;color:var(--faint);cursor:pointer;font-size:11px;padding:0 4px}' +
    '.mny-ratein{display:inline-flex;align-items:center;gap:3px;white-space:nowrap}.mny-ratein input{width:46px;text-align:right}' +
    '.mny-two{display:grid;grid-template-columns:1fr 1fr;gap:14px}.mny-two>div{padding:10px 12px;border-radius:10px;background:var(--surface-2)}@media (max-width:640px){.mny-two{grid-template-columns:1fr}}' +
    '.mny-cmp{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}.mny-cmpc{display:flex;flex-direction:column;gap:3px;text-align:left;padding:10px 12px;border-radius:10px;border:1.5px solid var(--line);background:var(--surface);font:inherit;font-size:13px;color:var(--text);cursor:pointer}.mny-cmpc.on{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,var(--surface))}.mny-cmpc b{font-weight:700}.mny-cmpn{margin:6px 0 0}' +
    '.mny-order .n{width:22px;height:22px;flex:none;border-radius:50%;background:var(--surface-2);border:1px solid var(--line-2);color:var(--text);font-size:12px;font-weight:700;display:inline-flex;align-items:center;justify-content:center}' +
    '.mny-tl{display:flex;align-items:center;gap:8px;margin:3px 0}.mny-tl .nm{width:110px;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.mny-tl .tr{flex:1;position:relative;height:10px;background:var(--surface-2);border-radius:999px;overflow:hidden}' +
    '.mny-tl .pay{position:absolute;left:0;top:0;bottom:0;background:color-mix(in srgb,var(--accent) 30%,transparent)}.mny-tl .focus{position:absolute;top:0;bottom:0;background:var(--accent);border-radius:999px}' +
    '.mny-tl.axis .tr{background:none;height:auto;display:flex;justify-content:space-between;font-size:11px;color:var(--faint)}.mny-tl.axis em{font-style:normal}' +
    '.mny-more{margin:6px 0 4px 2px}.mny-more summary{font-size:12.5px;color:var(--accent);cursor:pointer;margin-bottom:6px}' +
    '.mny-debt{border-bottom:1px dashed var(--line);padding-bottom:8px}.mny-debt:last-of-type{border-bottom:0}' +
    '.mny-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:12px}' +
    '.mny-stats>div{background:var(--surface-2);border-radius:12px;padding:10px 12px}.mny-stats span{display:block;font-size:12px;color:var(--muted)}.mny-stats b{font-size:18px}' +
    '.mny-stats .todo b{color:var(--accent)}.mny-stats .ok b{color:#16a34a}' +
    '.mny-info ul{margin:0;padding-left:18px;font-size:13.5px;line-height:1.55;color:var(--muted)}.mny-info li+li{margin-top:6px}' +
    '.mny-chips{display:flex;flex-wrap:wrap;gap:8px;align-items:center}' +
    '.mny-chip{display:inline-flex;align-items:center;gap:6px;background:var(--surface-2);border-radius:12px;padding:4px 4px 4px 4px}.mny-chip input{width:150px}.mny-chip em{font-style:normal;font-size:12px;color:var(--muted)}' +
    '.mny-ck.in{background:color-mix(in srgb,#22c55e 15%,transparent);border-color:#22c55e;color:#16a34a}' +
    '.mny-goals{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}' +
    '.mny-goal-h{display:flex;align-items:center;gap:14px;margin-bottom:10px}.mny-goal-h .mny-ring{margin:0;flex:none}.mny-goal-t{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}.mny-goal-t h3{margin:0}' +
    '.mny-gname{font-weight:700;font-size:15px!important;width:100%}.mny-goal .mny-row+.mny-row{margin-top:8px}' +
    '.mny-sec-h{font-family:var(--font-head);font-weight:800;font-size:22px;margin:16px 0 2px}' +
    ':root[data-theme=holiday] .mny-sec-h{font-size:30px}:root[data-theme=holiday] .mny-card h3{font-size:25px}:root[data-theme=holiday] .mny-gname{font-family:var(--font-head);font-size:24px}' +
    '.mny-event .mny-stats{margin-top:4px}.mny-plan{margin:10px 0 0;background:var(--accent-soft);border-radius:10px;padding:8px 11px;font-size:14px}' +
    '.mny-evbreak{background:none;border:0;padding:0 0 4px 2px;margin-top:-4px;font-size:12px;color:var(--accent);cursor:pointer;justify-self:start;text-align:left}.mny-evbreak:hover{text-decoration:underline}' +
    '.mny-guests{width:90px}.mny-evg{border:1px solid var(--line);border-radius:12px;padding:8px 10px}.mny-row.evitem.evgroup{grid-template-columns:22px minmax(120px,1fr) 118px 190px auto 96px 32px}.mny-evfold{border:0;background:none;font-size:14px;color:var(--muted);cursor:pointer;padding:0}' +
    '.mny-evtot{display:flex;flex-direction:column;line-height:1.15}.mny-evtot b{font-size:16px}.mny-evtot small{font-size:11px;color:var(--muted)}' +
    '.mny-evparts{margin:8px 0 2px 30px;display:flex;flex-direction:column;gap:6px}.mny-evph,.mny-evpart{display:grid;grid-template-columns:minmax(120px,1fr) 190px 14px 100px 80px 32px;gap:8px;align-items:center}.mny-evph{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}.mny-evph span:nth-child(5),.mny-evpt{text-align:right}' +
    '.mny-evq{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}.mny-evq>input{width:96px}.mny-evq .mny-chk{font-size:12px;gap:4px}.mny-evq small{flex-basis:100%;font-size:11px;color:var(--muted)}.mny-x{color:var(--muted);text-align:center}.mny-evpart .mny-cur input{width:100%}' +
    '@container (max-width:700px){.mny-evph{display:none}.mny-evpart{grid-template-columns:1fr 1fr 32px}.mny-evpart>input:first-child{grid-column:1/3}.mny-evpart .mny-del{grid-column:3;grid-row:1}.mny-x{display:none}.mny-evparts{margin-left:6px}.mny-row.evitem.evgroup{grid-template-columns:22px 1fr 1fr 32px}.mny-row.evitem.evgroup>input{grid-column:2/4}.mny-row.evitem.evgroup .mny-del{grid-column:4;grid-row:1}}' +
    '.mny-rows:has(.evitem){container-type:inline-size}.mny-row.evitem{display:grid;grid-template-columns:minmax(140px,1fr) 118px 190px auto 96px 32px;gap:8px;align-items:center}.mny-row.evitem .mny-cur input{width:100%}.mny-evpaid{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.mny-evpaid .mny-cur{flex:1}.mny-evleft{white-space:nowrap}' +
    '@container (max-width:700px){.mny-row.evitem,.mny-row.evitem.evgroup{display:flex;flex-wrap:wrap;gap:8px}.mny-row.evitem>*{order:3}.mny-row.evitem .mny-evfold{order:0}.mny-rows .mny-row.evitem>input:first-of-type{order:1;flex:1 1 calc(100% - 80px)}.mny-row.evitem .mny-del{order:2}.mny-row.evitem>.mny-cur,.mny-row.evitem .mny-evtot{flex:0 1 120px}.mny-row.evitem .mny-evpaid{flex:1 1 170px}.mny-row.evitem .mny-evleft:empty,.mny-row.evitem .mny-evpaid:empty{display:none}}' +
    '.mny-row.evitem>input:first-child{flex:1 1 200px}.mny-row.evitem.done>input:first-child{text-decoration:line-through;opacity:.6}' +
    '.mny-add.soft{border-style:dotted;color:var(--muted)}' +
    '.mny-dsel{display:inline-flex;gap:4px;align-items:center;flex-wrap:nowrap}.mny-dsel select{padding:7px 6px!important}.mny-dsel select[data-part=d]{width:62px}.mny-dclr{color:var(--faint);font-size:12px;padding:4px}' +
    '.mny-note{font-size:12px;color:var(--faint);text-align:center}' +
    '.mny-payday{font-size:13px;background:color-mix(in srgb,#22c55e 12%,transparent);border-radius:9px;padding:6px 9px;margin-bottom:6px}' +
    '.addon-today .mny-due{font-size:13.5px}' +
    '@media (max-width:640px){.mny-lbl{min-width:0}.mny-cur input{width:96px}.mny-tl .nm{width:80px}}';
  function ensureCss() { if (document.getElementById('mny-css')) return; var st = document.createElement('style'); st.id = 'mny-css'; st.textContent = CSS; document.head.appendChild(st); }

  /* ---------------- hook into Corner ---------------- */
  window.CornerAddons && window.CornerAddons.register({
    id: 'money', title: 'Money', subtitle: 'Paydays, bills, debts and taxes: one calm place.',
    init: function (api, refresh) {
      API = api; refreshToday = refresh || refreshToday; ensureCss();
      api.load().then(function (d) {
        D = norm(d); loaded = true;
        if (!d && (D.incomes.length || D.bills.length)) D.setupDone = true;
        if (migratedNow && api.editable) { migratedNow = false; save(); }
        if (api.editable) {
          var sb = false; D.debts.forEach(function (x) { if (x.startBal == null && (num(x.balance) > 0 || (x.payments || []).length)) { x.startBal = Math.round((num(x.balance) + (x.payments || []).reduce(function (a, q) { return a + num(q.a); }, 0)) * 100) / 100; sb = true; } });
          if (sb) save();
          D.debts.forEach(function (x) { if (!x.paidOff && String(x.balance == null ? '' : x.balance).trim() !== '' && num(x.balance) <= 0 && ((x.payments || []).length || x.balAt)) { var lp = (x.payments || []).map(function (q) { return q.d; }).sort().pop(); x.paidOff = lp || x.balAt || today(); x.winHidden = false; } });
          var bf = D.debts.filter(function (x) { return num(x.balance) <= 0 && x.paidOff && !x.win; }); if (bf.length) { bf.forEach(function (x) { x.win = winStats(x); }); save(); draw(); } }
        draw(); refreshToday();
      }, function () { D = norm(null); loaded = true; draw(); });
      api.watch(function (d) { if (!d || dirty || saveT || Date.now() - editsAt < 2000 || JSON.stringify(d) === lastSent) return; D = norm(d); loaded = true; if (!root || !root.contains(document.activeElement)) draw(); refreshToday(); });
    },
    mount: function (el, api) {
      API = API || api; ensureCss(); root = el;
      el.addEventListener('toggle', function (e) { var dt = e.target; if (dt && dt.open && dt.classList && dt.classList.contains('mny-wonrow')) { delete rolled[dt.getAttribute('data-winid')]; rollIn(dt.parentNode); } }, true);
      el.addEventListener('keydown', function (e) { var r = (e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('.mny-ordrow'); if (r) { e.preventDefault(); r.click(); } });
      el.addEventListener('input', onInput); el.addEventListener('change', onInput); el.addEventListener('click', onClick); el.addEventListener('focusout', onFocusOut);
      draw();
    },
    onShow: function () { draw(); },
    todayCard: function (el, api) { API = API || api; ensureCss(); return todayCard(el); }
  });
})();
