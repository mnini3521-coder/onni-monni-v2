/* ONNI_MONNI — клиентская логика. Один файл, модули запускаются по наличию элементов на странице. */
(function () {
  'use strict';

  var ONNI = window.ONNI || { auth: false, admin: false, csrf: '' };
  var root = document.documentElement;
  var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var canHover = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;

  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var HEART = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-6.7-4.35-9.3-8.1C.8 10.1 1.4 6.6 4.3 5c2.2-1.2 4.7-.6 6 1.2l1.7 2.1 1.7-2.1c1.3-1.8 3.8-2.4 6-1.2 2.9 1.6 3.5 5.1 1.6 7.9C18.7 16.65 12 21 12 21Z"/></svg>';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function linkify(escaped) {
    return escaped.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  function debounce(fn, ms) { var t; return function () { var a = arguments, c = this; clearTimeout(t); t = setTimeout(function () { fn.apply(c, a); }, ms); }; }

  /* ---------- сеть ---------- */
  function api(url, opts) {
    opts = opts || {};
    var headers = { 'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token': ONNI.csrf, 'Accept': 'application/json' };
    for (var k in (opts.headers || {})) headers[k] = opts.headers[k];
    opts.headers = headers; opts.credentials = 'same-origin';
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) {
        if (!r.ok || !data || data.ok === false) {
          var err = new Error((data && data.error) || 'Нет связи с сервером. Попробуйте ещё раз.');
          err.status = r.status; err.data = data; throw err;
        }
        return data;
      });
    });
  }

  /* ---------- тосты ---------- */
  var ICONS = {
    success: '<path d="M20 6 9 17l-5-5"/>',
    error: '<path d="M12 8v5M12 17h.01"/>',
    info: '<path d="M12 11v5M12 8h.01"/>'
  };
  function toast(msg, type, opts) {
    var box = $('#toasts'); if (!box) return;
    opts = opts || {}; type = type || 'info';
    while (box.children.length >= 4) box.firstChild.remove();
    var life = opts.life || 4500;
    var el = document.createElement('div');
    el.className = 'toast ' + type; el.style.setProperty('--life', life + 'ms');
    el.innerHTML = '<span class="t-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[type] || ICONS.info) + '</svg></span>' +
      '<span class="t-msg">' + esc(msg) + (opts.href ? ' <a class="link-soft" href="' + esc(opts.href) + '">' + esc(opts.linkText || 'Открыть') + '</a>' : '') + '</span>' +
      '<button class="t-x" type="button" aria-label="Закрыть">×</button><i class="t-bar"></i>';
    box.appendChild(el);
    var gone = false;
    function close() { if (gone) return; gone = true; el.classList.add('out'); setTimeout(function () { el.remove(); }, 380); }
    el.querySelector('.t-x').addEventListener('click', close);
    setTimeout(close, life);
  }
  window.onniToast = toast;

  (function showFlashes() {
    var d = $('#flashData'); if (!d) return;
    try {
      var list = JSON.parse(d.textContent);
      list.forEach(function (m, i) { setTimeout(function () { toast(m[1], m[0] === 'error' ? 'error' : 'success'); }, i * 180); });
      if (list.some(function (m) { return m[0] === 'error'; })) { var c = $('.auth-card'); if (c) c.classList.add('shake'); }
    } catch (e) {}
  })();

  /* ---------- локальное время ---------- */
  var dtf = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
  function localizeTimes(scope) {
    $$('time.js-time[datetime]', scope).forEach(function (t) {
      var d = new Date(t.getAttribute('datetime')); if (isNaN(d)) return;
      var f = t.getAttribute('data-fmt'), pad = function (n) { return (n < 10 ? '0' : '') + n; };
      if (f === 'date') t.textContent = pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
      else if (f === 'time') t.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes());
      else t.textContent = dtf ? dtf.format(d).replace(',', '') : t.textContent;
    });
  }
  localizeTimes();

  /* ---------- тема (с круговой волной) ---------- */
  (function theme() {
    var btn = $('#themeToggle'); if (!btn) return;
    function apply(t, x, y) {
      function set() {
        root.setAttribute('data-theme', t);
        try { localStorage.setItem('onni-theme', t); } catch (e) {}
        var m = $('#themeColor'); if (m) m.setAttribute('content', t === 'light' ? '#F6F3EC' : '#0A0A0F');
      }
      if (!document.startViewTransition || reduced) { set(); return; }
      var r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      var vt = document.startViewTransition(set);
      vt.ready.then(function () {
        root.animate({ clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + r + 'px at ' + x + 'px ' + y + 'px)'] },
          { duration: 700, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' });
      }).catch(function () {});
    }
    btn.addEventListener('click', function (e) {
      var b = btn.getBoundingClientRect();
      apply(root.getAttribute('data-theme') === 'light' ? 'dark' : 'light', e.clientX || b.left + b.width / 2, e.clientY || b.top + b.height / 2);
    });
    var m = $('#themeColor'); if (m && root.getAttribute('data-theme') === 'light') m.setAttribute('content', '#F6F3EC');
  })();

  /* ---------- шапка, прогресс, меню ---------- */
  (function chrome() {
    var header = $('#siteHeader'), bar = $('#progress'), ticking = false;
    function upd() {
      var y = window.scrollY || 0;
      if (header) header.classList.toggle('scrolled', y > 8);
      if (bar) { var h = document.documentElement.scrollHeight - innerHeight; bar.style.transform = 'scaleX(' + (h > 0 ? Math.min(1, y / h) : 0) + ')'; }
      ticking = false;
    }
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(upd); } }, { passive: true });
    upd();

    var wrap = $('#userMenu'), btn = $('#userMenuBtn');
    if (wrap && btn) {
      function set(open) { wrap.classList.toggle('open', open); btn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
      btn.addEventListener('click', function (e) { e.stopPropagation(); set(!wrap.classList.contains('open')); });
      document.addEventListener('click', function (e) { if (!wrap.contains(e.target)) set(false); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') set(false); });
    }
  })();

  /* ---------- бейджи уведомлений ---------- */
  (function badges() {
    if (!ONNI.auth) return;
    var last = null;
    function setBadge(kind, n) {
      $$('[data-badge="' + kind + '"] .badge').forEach(function (b) {
        b.hidden = !n; b.textContent = n > 9 ? '9+' : n;
        if (n) { b.style.animation = 'none'; void b.offsetWidth; b.style.animation = ''; }
      });
    }
    function poll() {
      if (document.hidden) return;
      api('/api/unread').then(function (d) {
        if (last !== null && d.notifications > last) {
          var bell = $('.bell-btn'); if (bell) { bell.classList.remove('ring'); void bell.offsetWidth; bell.classList.add('ring'); }
          toast('Новое уведомление', 'info', { href: '/notifications', linkText: 'Прочитать' });
        }
        last = d.notifications; setBadge('notifications', d.notifications); setBadge('chat', d.chat);
      }).catch(function () {});
    }
    var first = $('.bell-btn .badge'); last = first && !first.hidden ? parseInt(first.textContent, 10) || 0 : 0;
    setInterval(poll, 15000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
  })();

  /* ---------- счётчики и появление при прокрутке ---------- */
  (function observers() {
    var fmt = function (n) { return n.toLocaleString('ru-RU'); };
    var counters = $$('[data-count]');
    function run(el) {
      var target = parseInt(el.getAttribute('data-count'), 10) || 0;
      if (reduced || target === 0) { el.textContent = fmt(target); return; }
      var t0 = null, dur = 1300;
      function step(t) {
        if (!t0) t0 = t; var p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 4);
        el.textContent = fmt(Math.round(target * e)); if (p < 1) requestAnimationFrame(step);
      }
      el.textContent = '0'; requestAnimationFrame(step);
    }
    if (!('IntersectionObserver' in window)) { counters.forEach(function (c) { c.textContent = fmt(+c.getAttribute('data-count')); }); $$('[data-reveal]').forEach(function (r) { r.classList.add('in'); }); return; }
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { run(e.target); io.unobserve(e.target); } }); }, { threshold: .4 });
    counters.forEach(function (c) { io.observe(c); });
    var rv = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); rv.unobserve(e.target); } }); }, { threshold: .12 });
    $$('[data-reveal]').forEach(function (r) { $$(':scope > *', r).forEach(function (ch, i) { ch.style.setProperty('--i', i); }); rv.observe(r); });
  })();

  /* ---------- модалки и подтверждения ---------- */
  var openModal = null;
  function showModal(m) {
    m.classList.add('open'); m.setAttribute('aria-hidden', 'false'); openModal = m;
    root.classList.add('lock');
  }
  function hideModal(m) {
    m.classList.remove('open'); m.setAttribute('aria-hidden', 'true'); if (openModal === m) openModal = null;
    if (!$('.lightbox.open')) root.classList.remove('lock');
  }
  document.addEventListener('click', function (e) {
    var m = e.target.closest('.modal'); if (!m) return;
    if (e.target === m || e.target.closest('[data-close]')) hideModal(m);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && openModal) hideModal(openModal); });

  function confirmDialog(message) {
    return new Promise(function (resolve) {
      var m = document.createElement('div'); m.className = 'modal';
      m.innerHTML = '<div class="modal-box confirm-box" role="alertdialog"><h3>Подтвердите действие</h3><p>' + esc(message) + '</p><div class="confirm-actions"><button type="button" class="btn" data-no>Отмена</button><button type="button" class="btn btn-danger" data-yes>Удалить</button></div></div>';
      document.body.appendChild(m);
      requestAnimationFrame(function () { showModal(m); m.querySelector('[data-no]').focus(); });
      function done(v) { hideModal(m); document.removeEventListener('keydown', key); setTimeout(function () { m.remove(); }, 400); resolve(v); }
      function key(e) { if (e.key === 'Escape') done(false); }
      document.addEventListener('keydown', key);
      m.addEventListener('click', function (e) { if (e.target === m || e.target.closest('[data-no]')) done(false); else if (e.target.closest('[data-yes]')) done(true); });
    });
  }
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('form[data-confirm]'); if (!f || f.__ok) return;
    e.preventDefault();
    confirmDialog(f.getAttribute('data-confirm')).then(function (ok) { if (ok) { f.__ok = true; f.submit(); } });
  });

  var qrBtn = $('#qrBtn'), qrModal = $('#qrModal');
  if (qrBtn && qrModal) qrBtn.addEventListener('click', function () { showModal(qrModal); });

  /* ---------- поделиться / копировать ---------- */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (res, rej) {
      var ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy') ? res() : rej(); } catch (e) { rej(e); } ta.remove();
    });
  }
  function share(url, title) {
    if (navigator.share) { navigator.share({ title: title, url: url }).catch(function () {}); return; }
    copyText(url).then(function () { toast('Ссылка скопирована', 'success'); }).catch(function () { toast(url, 'info'); });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-share]'); if (b) share(b.getAttribute('data-share'), b.getAttribute('data-share-title') || 'ONNI_MONNI');
  });
  var shareBtn = $('#shareBtn'); if (shareBtn) shareBtn.addEventListener('click', function () { share(location.origin + '/', 'ONNI_MONNI — портфолио художника'); });
  var copyCard = $('#copyCard');
  if (copyCard) copyCard.addEventListener('click', function () {
    copyText('ONNI_MONNI').then(function () {
      copyCard.classList.add('copied'); setTimeout(function () { copyCard.classList.remove('copied'); }, 1800);
    }).catch(function () { toast('Ник: ONNI_MONNI', 'info'); });
  });

  /* ---------- лайки ---------- */
  function burst(el) {
    if (reduced) return;
    var b = document.createElement('span'); b.className = 'burst';
    var colors = ['#FF5D6C', '#F2A65A', '#7C6CFF', '#FF8FA3'];
    for (var i = 0; i < 10; i++) {
      var p = document.createElement('i'), a = (Math.PI * 2 * i) / 10 + Math.random() * .4, d = 26 + Math.random() * 18;
      p.style.setProperty('--x', Math.cos(a) * d + 'px'); p.style.setProperty('--y', Math.sin(a) * d + 'px');
      p.style.setProperty('--c', colors[i % colors.length]); b.appendChild(p);
    }
    el.appendChild(b); setTimeout(function () { b.remove(); }, 800);
  }
  function updateLikeUI(id, liked, count) {
    $$('.like-btn[data-work-id="' + id + '"]').forEach(function (b) {
      b.classList.toggle('liked', liked); b.setAttribute('aria-pressed', liked ? 'true' : 'false');
      var c = b.querySelector('[data-like-count]'); if (c) c.textContent = count;
      b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    });
    var card = $('.card[data-work-id="' + id + '"]');
    if (card) {
      var pill = $('.card-like-pill', card); pill.classList.toggle('liked', liked); $('b', pill).textContent = count;
      pill.classList.remove('bump'); void pill.offsetWidth; pill.classList.add('bump'); card.setAttribute('data-likes', count);
    }
  }
  function toggleLike(btn) {
    var id = btn.getAttribute('data-work-id');
    if (!ONNI.auth) { toast('Войдите, чтобы ставить лайки', 'info', { href: '/login?next=' + encodeURIComponent(location.pathname), linkText: 'Войти' }); return Promise.resolve(); }
    if (btn.__busy) return Promise.resolve(); btn.__busy = true;
    var was = btn.classList.contains('liked'), n = parseInt($('[data-like-count]', btn).textContent, 10) || 0;
    updateLikeUI(id, !was, n + (was ? -1 : 1));
    return api('/work/' + id + '/like', { method: 'POST' }).then(function (r) {
      updateLikeUI(id, r.liked, r.like_count); if (r.liked) burst(btn);
    }).catch(function (err) { updateLikeUI(id, was, n); toast(err.message, 'error'); }).then(function () { btn.__busy = false; });
  }
  document.addEventListener('click', function (e) { var b = e.target.closest('[data-like]'); if (b) toggleLike(b); });

  /* ---------- комментарии ---------- */
  function commentHTML(c) {
    return '<div class="comment-item new" data-id="' + c.id + '"><div class="avatar">' + esc((c.author || '?').charAt(0).toUpperCase()) + '</div>' +
      '<div class="comment-body"><div class="comment-head"><span class="comment-author">' + esc(c.author) + '</span><time class="comment-date js-time" datetime="' + esc(c.iso) + '">' + esc(c.date) + '</time></div>' +
      '<div class="comment-text">' + esc(c.text) + '</div></div>' +
      (c.can_delete ? '<form method="post" action="/comment/' + c.id + '/delete" data-comment-del><input type="hidden" name="_csrf" value="' + esc(ONNI.csrf) + '"><button type="submit" class="comment-del" aria-label="Удалить комментарий" title="Удалить"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></form>' : '') + '</div>';
  }
  function setCommentCount(box, n) {
    $$('[data-comment-count]', box).forEach(function (el) { el.textContent = n; });
    var id = box.getAttribute('data-work-id'), card = id && $('.card[data-work-id="' + id + '"] .card-meta span:nth-child(2)');
    if (card) card.lastChild.textContent = n;
  }
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('form[data-comment-form]'); if (!f) return;
    e.preventDefault();
    var ta = f.querySelector('textarea'), btn = f.querySelector('button[type=submit]'), box = f.closest('.comments');
    if (!ta.value.trim() || btn.classList.contains('loading')) return;
    btn.classList.add('loading');
    api(f.getAttribute('action'), { method: 'POST', body: new FormData(f) }).then(function (r) {
      var list = $('[data-comment-list]', box), empty = $('[data-empty]', list); if (empty) empty.remove();
      list.insertAdjacentHTML('afterbegin', commentHTML(r.comment)); localizeTimes(list);
      setCommentCount(box, r.comment_count); ta.value = ''; ta.style.height = ''; ta.dispatchEvent(new Event('input', { bubbles: true }));
    }).catch(function (err) { toast(err.message, 'error'); }).then(function () { btn.classList.remove('loading'); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.matches('.comment-form textarea')) {
      e.preventDefault(); var f = e.target.closest('form'); if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    }
  });
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('form[data-comment-del]'); if (!f) return;
    e.preventDefault();
    var item = f.closest('.comment-item'), box = f.closest('.comments');
    confirmDialog('Удалить этот комментарий?').then(function (ok) {
      if (!ok) return;
      api(f.getAttribute('action'), { method: 'POST', body: new FormData(f) }).then(function (r) {
        item.classList.add('removing'); setCommentCount(box, r.comment_count);
        setTimeout(function () {
          var list = item.parentNode; item.remove();
          if (!$('.comment-item', list)) list.innerHTML = '<p class="empty-note" data-empty>Комментариев пока нет. Будьте первым!</p>';
        }, 380);
      }).catch(function (err) { toast(err.message, 'error'); });
    });
  });
  document.addEventListener('input', function (e) {
    var ta = e.target; if (!ta.matches || !ta.matches('.comment-form textarea')) return;
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 220) + 'px';
    var c = $('[data-chars]', ta.closest('form')), max = ta.maxLength > 0 ? ta.maxLength : 1000;
    if (c) { c.textContent = ta.value.length + ' / ' + max; c.classList.toggle('warn', ta.value.length > max * .85); c.classList.toggle('max', ta.value.length >= max); }
  });

  /* ---------- индикатор вкладок ---------- */
  function placeInd(container, btn, ind, instant) {
    if (!btn || !ind) return;
    if (instant) ind.style.transition = 'none';
    ind.style.width = btn.offsetWidth + 'px'; ind.style.transform = 'translateX(' + btn.offsetLeft + 'px)';
    if (instant) { void ind.offsetWidth; ind.style.transition = ''; }
    if (container.scrollWidth > container.clientWidth) container.scrollTo({ left: btn.offsetLeft - (container.clientWidth - btn.offsetWidth) / 2, behavior: instant ? 'auto' : 'smooth' });
  }

  /* ---------- главная: галерея ---------- */
  (function gallery() {
    var grid = $('#grid'); if (!grid) return;
    var cards = $$('.card', grid), bar = $('#filterBar'), ind = $('.tab-ind', bar), ftabs = $$('.ftab', bar);
    var seg = $('#sortSeg'), segInd = $('.seg-ind', seg), segBtns = $$('button', seg);
    var state = { cat: 'all', q: '', sort: 'new' };
    var valid = ftabs.map(function (b) { return b.getAttribute('data-cat'); });
    var init = bar.getAttribute('data-initial'); if (valid.indexOf(init) > -1) state.cat = init;

    // загрузка картинок
    cards.forEach(function (c) {
      var img = $('img', c); if (!img) return;
      function ok() { img.classList.add('loaded'); var s = $('.skel', c); if (s) s.remove(); }
      function fail() {
        var id = +c.getAttribute('data-work-id') || 0, media = $('.card-media', c);
        img.remove(); var s = $('.skel', c); if (s) s.remove();
        media.insertAdjacentHTML('afterbegin', '<div class="ph" style="--h:' + (id * 47 % 360) + '"><span>' + esc(c.getAttribute('data-title')) + '</span></div>');
      }
      if (img.complete && img.naturalWidth) ok(); else { img.addEventListener('load', ok); img.addEventListener('error', fail); }
    });

    // появление карточек
    var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) {
      var k = 0; es.forEach(function (e) {
        if (!e.isIntersecting) return;
        e.target.style.setProperty('--d', Math.min(k++, 10) * 60 + 'ms'); e.target.classList.add('in'); io.unobserve(e.target);
      });
    }, { threshold: .08, rootMargin: '0px 0px -40px 0px' }) : null;

    function match(c) {
      return (state.cat === 'all' || c.getAttribute('data-cat') === state.cat) && (!state.q || c.getAttribute('data-title').indexOf(state.q) > -1);
    }
    function sorter(a, b) {
      if (state.sort === 'popular') {
        var d = (+b.getAttribute('data-likes')) - (+a.getAttribute('data-likes')); if (d) return d;
        d = (+b.getAttribute('data-views')) - (+a.getAttribute('data-views')); if (d) return d;
      }
      return (+a.getAttribute('data-idx')) - (+b.getAttribute('data-idx'));
    }
    var empty = $('#emptyState'), emptyText = $('#emptyText'), resetBtn = $('#resetFilters');
    function render() {
      cards.slice().sort(sorter).forEach(function (c) { grid.appendChild(c); });
      var shown = 0;
      cards.forEach(function (c) {
        var show = match(c); c.hidden = !show; c.classList.remove('in');
        if (show) { shown++; if (io) { io.unobserve(c); io.observe(c); } else c.classList.add('in'); }
      });
      if (cards.length) {
        empty.hidden = shown > 0; resetBtn.hidden = shown > 0;
        if (!shown) emptyText.textContent = 'Ничего не нашлось. Попробуйте другую вкладку или запрос.';
      }
    }
    function apply(instant) {
      if (instant || reduced) { render(); return; }
      grid.classList.add('switching');
      setTimeout(function () { render(); requestAnimationFrame(function () { grid.classList.remove('switching'); }); }, 210);
    }
    function sync() {
      var u = new URL(location.href); if (state.cat === 'all') u.searchParams.delete('cat'); else u.searchParams.set('cat', state.cat);
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
    function setTab(cat, instant) {
      state.cat = cat; var b = ftabs.filter(function (x) { return x.getAttribute('data-cat') === cat; })[0] || ftabs[0];
      ftabs.forEach(function (x) { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b ? 'true' : 'false'); });
      placeInd(bar, b, ind, instant);
    }
    ftabs.forEach(function (b) { b.addEventListener('click', function () { var c = b.getAttribute('data-cat'); if (c === state.cat) return; setTab(c); sync(); apply(); }); });
    segBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.classList.contains('active')) return;
        segBtns.forEach(function (x) { x.classList.toggle('active', x === b); }); placeInd(seg, b, segInd); state.sort = b.getAttribute('data-sort'); apply();
      });
    });
    // поиск
    var sBox = $('#searchBox'), sIn = $('#searchInput'), sBtn = $('#searchBtn');
    sBtn.addEventListener('click', function (e) { e.preventDefault(); sBox.classList.toggle('open'); if (sBox.classList.contains('open')) sIn.focus(); else { sIn.value = ''; state.q = ''; apply(); } });
    sIn.addEventListener('input', debounce(function () { state.q = sIn.value.trim().toLowerCase(); apply(); }, 180));
    sIn.addEventListener('keydown', function (e) { if (e.key === 'Escape') sBtn.click(); });
    resetBtn.addEventListener('click', function () { sIn.value = ''; state.q = ''; sBox.classList.remove('open'); resetBtn.hidden = true; setTab('all'); sync(); apply(); });

    function place() { setTab(state.cat, true); placeInd(seg, $('button.active', seg), segInd, true); }
    place(); render();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(place);
    window.addEventListener('resize', debounce(place, 150));

    // наклон карточек
    if (canHover && !reduced) {
      grid.addEventListener('pointermove', function (e) {
        var m = e.target.closest('.card-media'); if (!m || e.pointerType !== 'mouse') return;
        var r = m.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
        m.style.setProperty('--ry', (x * 6).toFixed(2) + 'deg'); m.style.setProperty('--rx', (-y * 6).toFixed(2) + 'deg');
      });
      grid.addEventListener('pointerout', function (e) { var m = e.target.closest('.card-media'); if (m) { m.style.setProperty('--rx', '0deg'); m.style.setProperty('--ry', '0deg'); } });
    }

    /* ---------- лайтбокс ---------- */
    var lb = $('#lightbox'), box = $('.lb-box', lb), media = $('#lbMedia'), img = $('#lbImg'), ph = $('#lbPh'), panel = $('#lbPanel'), counter = $('#lbCounter'), heart = $('#lbHeart');
    var ids = [], pos = 0, token = 0, lastFocus = null, isOpen = false;

    function cardOf(id) { return $('.card[data-work-id="' + id + '"]', grid); }
    function panelHTML(w) {
      var banner = ONNI.auth ? '' : '<div class="auth-banner"><div><p>Хочешь лайкнуть или написать?</p><div class="sub">Регистрация — меньше минуты.</div></div><a class="btn btn-primary btn-sm" href="/register">Создать аккаунт</a></div>';
      var form = ONNI.auth ? '<form class="comment-form" method="post" action="/work/' + w.id + '/comment" data-comment-form><input type="hidden" name="_csrf" value="' + esc(ONNI.csrf) + '"><textarea name="text" placeholder="Напишите комментарий…" maxlength="1000" required rows="2"></textarea><div class="comment-form-row"><span class="char-count" data-chars>0 / 1000</span><button type="submit" class="btn btn-primary btn-sm">Отправить</button></div></form>' : '';
      var comments = w.comments.length ? w.comments.map(function (c) { return commentHTML(c).replace(' new"', '"'); }).join('') : '<p class="empty-note" data-empty>Комментариев пока нет. Будьте первым!</p>';
      return '<div class="work-tag" style="align-self:flex-start">' + esc(w.category_label) + '</div>' +
        '<h2 class="lb-title">' + esc(w.title) + '</h2>' +
        '<div class="work-stats"><span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' + w.views + '</span><span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7V3m8 4V3M3 11h18M5 21h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Z"/></svg><time class="js-time" data-fmt="date" datetime="' + esc(w.iso) + '">' + esc(w.date) + '</time></span></div>' +
        (w.description ? '<p class="work-description">' + esc(w.description) + '</p>' : '') +
        '<div class="work-actions"><button class="like-btn ' + (w.is_liked ? 'liked' : '') + '" type="button" data-like data-work-id="' + w.id + '" aria-pressed="' + w.is_liked + '">' + HEART + '<span data-like-count>' + w.like_count + '</span></button>' +
        '<button class="btn btn-sm" type="button" data-share="' + esc(w.url) + '" data-share-title="' + esc(w.title) + '">Поделиться</button>' +
        '<a class="btn btn-sm" href="/work/' + w.id + '">Страница работы</a></div>' + banner +
        '<div class="comments" data-work-id="' + w.id + '"><h3>Комментарии <span class="count" data-comment-count>' + w.comment_count + '</span></h3>' + form + '<div class="comment-list" data-comment-list>' + comments + '</div></div>';
    }
    function setHash(id) { history.replaceState(null, '', location.pathname + location.search + (id ? '#work-' + id : '')); }
    function showImage(src, w, dir) {
      ph.hidden = true;
      if (!src) { img.hidden = true; ph.hidden = false; ph.style.setProperty('--h', ((w ? w.hue : 0))); $('span', ph).textContent = w ? w.title : ''; return; }
      img.hidden = false;
      if (img.getAttribute('src') === src) return;
      img.style.setProperty('--dx', (dir > 0 ? 30 : -30) + 'px');
      img.classList.remove('swap-in'); img.src = src;
      img.onload = function () { img.classList.remove('swap-out'); void img.offsetWidth; img.classList.add('swap-in'); };
    }
    function load(id, dir) {
      var my = ++token, c = cardOf(id), cimg = c && $('img', c);
      counter.textContent = (pos + 1) + ' / ' + ids.length; setHash(id);
      if (cimg) showImage(cimg.currentSrc || cimg.src, null, dir);
      else if (c && $('.ph', c)) showImage(null, { hue: (id * 47 % 360), title: c.getAttribute('data-title') }, dir);
      panel.classList.remove('fresh'); panel.innerHTML = '<div class="lb-loading"></div>'; box.scrollTop = 0; panel.scrollTop = 0;
      api('/api/work/' + id).then(function (r) {
        if (my !== token) return; var w = r.work;
        showImage(w.image_src, w, dir); panel.innerHTML = panelHTML(w); localizeTimes(panel);
        void panel.offsetWidth; panel.classList.add('fresh');
        [1, -1].forEach(function (d) { var n = cardOf(ids[(pos + d + ids.length) % ids.length]), ni = n && $('img', n); if (ni) { var p = new Image(); p.src = ni.currentSrc || ni.src; } });
      }).catch(function (err) { if (my === token) panel.innerHTML = '<p class="empty-note">' + esc(err.message) + '</p>'; });
    }
    function open(id) {
      if (isOpen) return;
      ids = cards.filter(function (c) { return !c.hidden; }).map(function (c) { return +c.getAttribute('data-work-id'); });
      pos = Math.max(0, ids.indexOf(id)); if (ids.indexOf(id) < 0) { ids = [id]; pos = 0; }
      lastFocus = document.activeElement; isOpen = true;
      var c = cardOf(id), r = c && c.getBoundingClientRect();
      lb.classList.add('open'); lb.setAttribute('aria-hidden', 'false'); root.classList.add('lock');
      if (r && !reduced && innerWidth > 860) {
        var b = box.getBoundingClientRect(), s = Math.min(1, r.width / b.width);
        box.style.transition = 'none'; box.style.opacity = '0';
        box.style.transform = 'translate(' + ((r.left + r.width / 2) - (b.left + b.width / 2)) + 'px,' + ((r.top + r.height / 2) - (b.top + b.height / 2)) + 'px) scale(' + s + ')';
        void box.offsetWidth; box.style.transition = ''; box.style.transform = ''; box.style.opacity = '';
      }
      load(id, 1); $('#lbClose').focus({ preventScroll: true });
    }
    function close() {
      if (!isOpen) return; isOpen = false; token++;
      var c = cardOf(ids[pos]), r = c && !c.hidden && c.getBoundingClientRect();
      if (r && !reduced && innerWidth > 860 && r.bottom > 0 && r.top < innerHeight) {
        var b = box.getBoundingClientRect(), s = Math.min(1, r.width / b.width);
        box.style.transform = 'translate(' + ((r.left + r.width / 2) - (b.left + b.width / 2)) + 'px,' + ((r.top + r.height / 2) - (b.top + b.height / 2)) + 'px) scale(' + s + ')'; box.style.opacity = '0';
      }
      lb.classList.remove('open'); lb.setAttribute('aria-hidden', 'true'); setHash(null);
      setTimeout(function () { box.style.transform = ''; box.style.opacity = ''; if (!isOpen && !openModal) root.classList.remove('lock'); }, 420);
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }
    function step(dir) {
      if (ids.length < 2) return; pos = (pos + dir + ids.length) % ids.length;
      if (reduced) { load(ids[pos], dir); return; }
      img.style.setProperty('--dx', (dir > 0 ? -30 : 30) + 'px'); img.classList.add('swap-out');
      setTimeout(function () { load(ids[pos], dir); }, 170);
    }
    function likeFromImage() {
      heart.classList.remove('show'); void heart.offsetWidth; heart.classList.add('show');
      var b = $('.like-btn', panel); if (b && !b.classList.contains('liked')) toggleLike(b);
      else if (!ONNI.auth) toast('Войдите, чтобы ставить лайки', 'info', { href: '/login', linkText: 'Войти' });
    }

    grid.addEventListener('click', function (e) {
      var c = e.target.closest('.card'); if (!c || e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
      e.preventDefault(); open(+c.getAttribute('data-work-id'));
    });
    $('#lbClose').addEventListener('click', close); $('#lbPrev').addEventListener('click', function () { step(-1); }); $('#lbNext').addEventListener('click', function () { step(1); });
    lb.addEventListener('click', function (e) { if (e.target === lb) close(); });
    img.addEventListener('dblclick', likeFromImage);
    document.addEventListener('keydown', function (e) {
      if (!isOpen) return; var t = e.target.tagName;
      if (e.key === 'Escape' && !openModal) close();
      else if (t !== 'TEXTAREA' && t !== 'INPUT') { if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1); }
      if (e.key === 'Tab') {
        var f = $$('button:not([disabled]), a[href], textarea, input:not([type=hidden])', box).filter(function (x) { return x.offsetParent !== null; });
        if (!f.length) return; var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    // свайпы на телефоне
    var sx = 0, sy = 0, dx = 0, dy = 0, tracking = false, tapT = 0;
    media.addEventListener('touchstart', function (e) { if (e.touches.length !== 1) return; tracking = true; sx = e.touches[0].clientX; sy = e.touches[0].clientY; dx = dy = 0; }, { passive: true });
    media.addEventListener('touchmove', function (e) {
      if (!tracking) return; dx = e.touches[0].clientX - sx; dy = e.touches[0].clientY - sy;
      if (Math.abs(dx) > Math.abs(dy)) img.style.transform = 'translateX(' + dx * .5 + 'px)';
      else if (dy > 0 && box.scrollTop <= 0) img.style.transform = 'translateY(' + dy * .4 + 'px) scale(' + (1 - Math.min(dy, 300) / 1500) + ')';
    }, { passive: true });
    media.addEventListener('touchend', function () {
      if (!tracking) return; tracking = false; img.style.transform = '';
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
      else if (dy > 110 && Math.abs(dy) > Math.abs(dx)) close();
      else if (Math.abs(dx) < 8 && Math.abs(dy) < 8) { var n = Date.now(); if (n - tapT < 320) likeFromImage(); tapT = n; }
    });

    var m = /^#work-(\d+)$/.exec(location.hash); if (m && cardOf(+m[1])) setTimeout(function () { open(+m[1]); }, 400);
  })();

  /* ---------- главная: hero ---------- */
  (function hero() {
    var h = $('#hero'), cv = h && $('.hero-canvas', h); if (!cv || reduced) return;
    var tx = .5, ty = .35, cx = .5, cy = .35, auto = !canHover, visible = true, t0 = performance.now();
    h.addEventListener('pointermove', function (e) { if (e.pointerType === 'touch') return; var r = h.getBoundingClientRect(); tx = (e.clientX - r.left) / r.width; ty = (e.clientY - r.top) / r.height; auto = false; });
    h.addEventListener('pointerleave', function () { if (canHover) { tx = .5; ty = .35; } });
    if ('IntersectionObserver' in window) new IntersectionObserver(function (es) { visible = es[0].isIntersecting; }).observe(h);
    (function loop(t) {
      if (visible && !document.hidden) {
        if (auto) { var s = (t - t0) / 1000; tx = .5 + Math.cos(s * .5) * .3; ty = .4 + Math.sin(s * .7) * .22; }
        cx += (tx - cx) * .08; cy += (ty - cy) * .08;
        cv.style.setProperty('--mx', (cx * 100).toFixed(2) + '%'); cv.style.setProperty('--my', (cy * 100).toFixed(2) + '%');
      }
      requestAnimationFrame(loop);
    })(t0);
  })();

  /* ---------- формы входа / регистрации ---------- */
  $$('[data-toggle-pass]').forEach(function (b) {
    b.addEventListener('click', function () {
      var i = b.parentNode.querySelector('input'); var show = i.type === 'password';
      i.type = show ? 'text' : 'password'; b.classList.toggle('on', show);
    });
  });
  (function strength() {
    var i = $('input[data-strength]'), s = $('#strength'); if (!i || !s) return;
    var label = $('span', s), names = ['', 'Слабый', 'Так себе', 'Хороший', 'Отличный'];
    i.addEventListener('input', function () {
      var v = i.value, n = 0; if (v.length >= 6) n++; if (v.length >= 9) n++; if (/[A-ZА-Я]/.test(v) && /[a-zа-я]/.test(v)) n++; if (/\d/.test(v) && /[^\w\s]|_/.test(v)) n++;
      if (!v) n = 0; s.setAttribute('data-s', n); label.textContent = names[n];
    });
  })();
  $$('.comment-form textarea').forEach(function (t) { t.dispatchEvent(new Event('input', { bubbles: true })); });

  /* ---------- загрузка файла (админка) ---------- */
  (function dropzone() {
    var dz = $('#dropzone'); if (!dz) return;
    var input = $('input[type=file]', dz), prev = $('#dzPreview');
    function show(file) {
      if (!file || !/^image\//.test(file.type)) { if (file) toast('Выберите файл-картинку', 'error'); return; }
      if (file.size > 12 * 1024 * 1024) { toast('Файл больше 12 МБ', 'error'); input.value = ''; return; }
      prev.src = URL.createObjectURL(file); prev.hidden = false; dz.classList.add('has-img');
    }
    if (prev && !prev.hidden) dz.classList.add('has-img');
    input.addEventListener('change', function () { show(input.files[0]); });
    ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('drag'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function () { dz.classList.remove('drag'); }); });
    dz.addEventListener('drop', function (e) {
      e.preventDefault(); if (e.dataTransfer.files.length) { try { input.files = e.dataTransfer.files; } catch (x) {} show(e.dataTransfer.files[0]); }
    });
  })();

  /* ---------- админка: вкладки и статус ---------- */
  (function admin() {
    var tabs = $('#adminTabs'); if (!tabs) return;
    var btns = $$('.atab', tabs), ind = $('.tab-ind', tabs), current = null;
    function go(name, instant) {
      var b = btns.filter(function (x) { return x.getAttribute('data-panel') === name; })[0] || btns[0]; name = b.getAttribute('data-panel');
      var from = btns.indexOf(btns.filter(function (x) { return x.classList.contains('active'); })[0]), to = btns.indexOf(b);
      btns.forEach(function (x) { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b ? 'true' : 'false'); });
      $$('.apanel').forEach(function (p) {
        var on = p.id === 'panel-' + name;
        if (on && !p.classList.contains('active')) { p.classList.toggle('from-left', to < from); p.classList.add('active'); } else if (!on) p.classList.remove('active');
      });
      placeInd(tabs, b, ind, instant); current = name;
    }
    btns.forEach(function (b) { b.addEventListener('click', function () { var n = b.getAttribute('data-panel'); go(n); history.replaceState(null, '', '#' + n); }); });
    function fromHash(instant) { go((location.hash || '').slice(1) || 'overview', instant); }
    window.addEventListener('hashchange', function () { fromHash(false); });
    fromHash(true); if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { go(current, true); });
    window.addEventListener('resize', debounce(function () { go(current, true); }, 150));

    var inp = $('#statusInput'), pv = $('#statusPreview');
    if (inp && pv) {
      inp.addEventListener('input', function () { pv.textContent = inp.value || '…'; });
      $$('#statusChips .chip').forEach(function (c) { c.addEventListener('click', function () { inp.value = c.getAttribute('data-status'); pv.textContent = inp.value; inp.focus(); }); });
    }
  })();

  /* ---------- просмотр картинки ---------- */
  function openViewer(src) {
    var v = document.createElement('div'); v.className = 'img-viewer'; v.innerHTML = '<img alt="">'; v.firstChild.src = src; document.body.appendChild(v);
    requestAnimationFrame(function () { v.classList.add('open'); });
    function close() { v.classList.remove('open'); document.removeEventListener('keydown', key); setTimeout(function () { v.remove(); }, 350); }
    function key(e) { if (e.key === 'Escape') close(); }
    v.addEventListener('click', close); document.addEventListener('keydown', key);
  }
  var wi = $('#workImage img'); if (wi) wi.addEventListener('click', function () { openViewer(wi.src); });
  document.addEventListener('click', function (e) { var i = e.target.closest('.chat-bubble img'); if (i) openViewer(i.src); });

  /* ---------- чат ---------- */
  (function chat() {
    var page = $('#chatPage'); if (!page) return;
    var win = $('#chatWindow'), form = $('#chatForm'), text = $('#chatText'), file = $('#chatFile'), prev = $('#chatPreview'), toBottom = $('#toBottom'), empty = $('#chatEmpty');
    var adminView = page.getAttribute('data-admin-view') === '1', pollUrl = page.getAttribute('data-poll-url');
    var seen = {}, lastId = 0, sending = false;

    function ids() { return $$('.chat-bubble[data-id]', win); }
    ids().forEach(function (b) { var i = +b.getAttribute('data-id'); seen[i] = 1; if (i > lastId) lastId = i; });
    localizeTimes(win);

    function dayLabel(d) {
      var t = new Date(), y = new Date(Date.now() - 864e5);
      if (d.toDateString() === t.toDateString()) return 'Сегодня'; if (d.toDateString() === y.toDateString()) return 'Вчера';
      return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' });
    }
    function decorate() {
      $$('.chat-day', win).forEach(function (d) { d.remove(); }); var prevKey = '';
      ids().forEach(function (b) {
        var d = new Date(b.getAttribute('data-iso')); if (isNaN(d)) return; var k = d.toDateString();
        if (k !== prevKey) { var s = document.createElement('div'); s.className = 'chat-day'; s.textContent = dayLabel(d); win.insertBefore(s, b); prevKey = k; }
      });
    }
    function nearBottom() { return win.scrollHeight - win.scrollTop - win.clientHeight < 140; }
    function down(smooth) { win.style.scrollBehavior = smooth ? 'smooth' : 'auto'; win.scrollTop = win.scrollHeight; }
    function append(m) {
      if (seen[m.id]) return; seen[m.id] = 1; if (m.id > lastId) lastId = m.id;
      var b = document.createElement('div'); b.className = 'chat-bubble ' + (m.sender_is_admin === adminView ? 'mine' : 'theirs');
      b.setAttribute('data-id', m.id); b.setAttribute('data-iso', m.iso);
      b.innerHTML = (m.text ? '<div class="chat-text">' + linkify(esc(m.text)) + '</div>' : '') + (m.image_url ? '<img src="' + esc(m.image_url) + '" alt="Изображение в чате">' : '') +
        '<time class="chat-time js-time" data-fmt="time" datetime="' + esc(m.iso) + '">' + esc(m.created_at) + '</time>';
      win.insertBefore(b, empty); empty.hidden = true; localizeTimes(b); decorate();
    }
    decorate(); down(false);
    win.addEventListener('scroll', function () { toBottom.classList.toggle('show', !nearBottom()); }, { passive: true });
    toBottom.addEventListener('click', function () { down(true); });
    $$('.chat-bubble img', win).forEach(function (i) { i.addEventListener('load', function () { if (nearBottom()) down(false); }); });

    function poll() {
      if (document.hidden) return;
      api(pollUrl + '?after_id=' + lastId).then(function (d) {
        if (!d.messages || !d.messages.length) return; var stick = nearBottom();
        d.messages.forEach(append); if (stick) down(true); else toBottom.classList.add('show');
      }).catch(function () {});
    }
    setInterval(poll, 3000); document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });

    file.addEventListener('change', function () {
      var f = file.files[0]; if (!f) return;
      if (!/^image\//.test(f.type) || f.size > 12 * 1024 * 1024) { toast('Нужна картинка до 12 МБ', 'error'); file.value = ''; return; }
      $('img', prev).src = URL.createObjectURL(f); prev.hidden = false; text.focus();
    });
    $('#chatPreviewX').addEventListener('click', function () { file.value = ''; prev.hidden = true; });

    form.addEventListener('submit', function (e) {
      e.preventDefault(); if (sending) return;
      if (!text.value.trim() && !file.files[0]) return;
      sending = true; var btn = $('.chat-send', form); btn.classList.remove('flying'); void btn.offsetWidth; btn.classList.add('flying');
      api(form.getAttribute('action'), { method: 'POST', body: new FormData(form) }).then(function (r) {
        append(r.message); text.value = ''; file.value = ''; prev.hidden = true; down(true);
      }).catch(function (err) { toast(err.message, 'error'); }).then(function () { sending = false; text.focus(); });
    });
  })();

  /* ---------- музыка ---------- */
  (function music() {
    var p = $('#musicPlayer'), a = $('#ambientAudio'), b = $('#musicToggle'); if (!p || !a) return;
    fetch(a.getAttribute('src'), { method: 'HEAD' }).then(function (r) { if (r.ok) p.hidden = false; }).catch(function () {});
    var fadeT;
    function fade(to, done) {
      clearInterval(fadeT); fadeT = setInterval(function () {
        var v = a.volume + (to > a.volume ? .06 : -.06);
        if ((to > a.volume && v >= to) || (to < a.volume && v <= to)) { a.volume = to; clearInterval(fadeT); if (done) done(); } else a.volume = Math.max(0, Math.min(1, v));
      }, 40);
    }
    b.addEventListener('click', function () {
      if (a.paused) { a.volume = 0; a.play().then(function () { p.classList.add('playing'); fade(.55); }).catch(function () { toast('Не удалось включить музыку', 'error'); }); }
      else fade(0, function () { a.pause(); p.classList.remove('playing'); });
    });
  })();

  window.addEventListener('pageshow', function (e) { if (e.persisted) $$('.btn.loading').forEach(function (b) { b.classList.remove('loading'); }); });
  document.addEventListener('submit', function (e) {
    var f = e.target; if (e.defaultPrevented || !f.matches || !f.matches('form[method="post"]')) return;
    var b = f.querySelector('button[type=submit].btn-primary'); if (b) setTimeout(function () { if (!e.defaultPrevented) b.classList.add('loading'); }, 0);
  });
})();
