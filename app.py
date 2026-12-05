# -*- coding: utf-8 -*-
"""
ONNI_MONNI — сайт-портфолио (Flask).

Что исправлено по сравнению со старой версией (коротко):
  * allowed_file падал с AttributeError (rsplit без индекса) — из-за этого не работала загрузка фото;
  * статус в шапке: админка падала (str вместо объекта) и кэш не сбрасывался;
  * кэш вкладок не сбрасывался после создания/удаления;
  * строка подключения к PostgreSQL (postgres:// и postgresql://) теперь приводится к psycopg3;
  * N+1 запросы к БД на главной (category_label, лайки, комментарии);
  * открытые редиректы (?next=) и отсутствие CSRF-защиты;
  * выход через GET, регистр имён пользователей, ограничение попыток входа;
  * просмотры накручивались при каждом открытии — теперь 1 раз за сессию;
  * время показывалось по UTC — теперь переводится в часовой пояс посетителя на клиенте;
  * блок scripts в chat.html рендерился дважды (двойной опрос сервера);
  * обработчики в лайтбоксе накапливались при листании работ;
  * заглушки-ссылки postimg.cc вместо картинок — теперь красивые плейсхолдеры.
"""
import os
import io
import re
import hmac
import time
import secrets
import logging
from datetime import datetime, timezone
from functools import wraps
from urllib.parse import urlparse, urljoin

import requests
from PIL import Image, ImageOps
from flask import (
    Flask, render_template, redirect, url_for, request,
    flash, abort, jsonify, session
)
from flask_sqlalchemy import SQLAlchemy
from flask_login import (
    LoginManager, UserMixin, login_user, logout_user,
    login_required, current_user
)
from sqlalchemy.exc import IntegrityError
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import generate_password_hash, check_password_hash

logging.basicConfig(level=logging.INFO)
log = logging.getLogger('onni')

BASE_DIR = os.path.abspath(os.path.dirname(__file__))
UPLOAD_FOLDER = os.path.join(BASE_DIR, 'static', 'uploads')
ALLOWED_EXTENSIONS = {'png', 'jpg', 'jpeg', 'gif', 'webp'}

app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

DEFAULT_SECRET = 'onni-monni-secret-key-change-me'
app.config['SECRET_KEY'] = os.environ.get('SECRET_KEY', DEFAULT_SECRET)
app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'
app.config['SESSION_COOKIE_HTTPONLY'] = True
app.config['SESSION_COOKIE_SECURE'] = os.environ.get('COOKIE_SECURE') == '1'
app.config['REMEMBER_COOKIE_DURATION'] = 60 * 60 * 24 * 30
app.config['REMEMBER_COOKIE_HTTPONLY'] = True
app.config['REMEMBER_COOKIE_SAMESITE'] = 'Lax'
app.config['PERMANENT_SESSION_LIFETIME'] = 60 * 60 * 24 * 30


def _normalize_db_url(url):
    """postgres:// и postgresql:// -> postgresql+psycopg:// (psycopg 3)."""
    url = (url or '').strip()
    if not url:
        return 'sqlite:///' + os.path.join(BASE_DIR, 'onni.db')
    if url.startswith('postgres://'):
        return 'postgresql+psycopg://' + url[len('postgres://'):]
    if url.startswith('postgresql://'):
        return 'postgresql+psycopg://' + url[len('postgresql://'):]
    return url


app.config['SQLALCHEMY_DATABASE_URI'] = _normalize_db_url(os.environ.get('DATABASE_URL'))
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
app.config['SQLALCHEMY_ENGINE_OPTIONS'] = {'pool_pre_ping': True, 'pool_recycle': 280}
app.config['UPLOAD_FOLDER'] = UPLOAD_FOLDER
app.config['MAX_CONTENT_LENGTH'] = 12 * 1024 * 1024

# .strip() убирает случайные пробелы и переносы строки, попавшие при копировании значений
SUPABASE_URL = os.environ.get('SUPABASE_URL', '').strip().rstrip('/')
SUPABASE_KEY = os.environ.get('SUPABASE_KEY', '').strip()
SUPABASE_BUCKET = os.environ.get('SUPABASE_BUCKET', 'uploads').strip() or 'uploads'

db = SQLAlchemy(app)
login_manager = LoginManager(app)
login_manager.login_view = 'login'
login_manager.login_message = 'Войдите, чтобы продолжить.'
login_manager.login_message_category = 'error'

DEFAULT_ADMIN_USERNAME = os.environ.get('ADMIN_USERNAME', 'admin')
DEFAULT_ADMIN_EMAIL = os.environ.get('ADMIN_EMAIL', 'monioni60@gmail.com')
DEFAULT_ADMIN_PASSWORD = os.environ.get('ADMIN_PASSWORD', 'admin123')
DEFAULT_TAGS = [('Цифровой арт', 'digital'), ('Традиционный арт', 'traditional'), ('Фото', 'photo')]
DEFAULT_STATUS_TEXT = '🟢 Свободен для заказов'
LEGACY_NAMES = {'digital': 'Цифровой арт', 'traditional': 'Традиционный арт', 'photo': 'Фото'}
# Ссылки-заглушки из старой версии сида: картинки по ним никогда не открывались.
PLACEHOLDER_URLS = {'https://postimg.cc', 'http://postimg.cc'}


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(dt):
    """Время в UTC -> ISO-строка; на клиенте переводится в локальный часовой пояс."""
    return dt.isoformat(timespec='seconds') + 'Z' if dt else ''


def fmt_dt(dt, with_time=True):
    if not dt:
        return ''
    return dt.strftime('%d.%m.%Y %H:%M' if with_time else '%d.%m.%Y')


app.jinja_env.filters['iso'] = iso
app.jinja_env.filters['fmt'] = fmt_dt
app.jinja_env.filters['fmt_date'] = lambda d: fmt_dt(d, False)


# ----------------------------------------------------------------------------
# Хранение картинок
# ----------------------------------------------------------------------------
def allowed_file(filename):
    # Баг в старой версии: filename.rsplit('.', 1).lower() — rsplit возвращает список.
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS


def _supabase_headers(content_type=None):
    """Новые ключи sb_secret_... не JWT: их нельзя слать в Authorization, только в apikey."""
    h = {'apikey': SUPABASE_KEY}
    if not SUPABASE_KEY.startswith('sb_'):
        h['Authorization'] = f'Bearer {SUPABASE_KEY}'
    if content_type:
        h['Content-Type'] = content_type
    return h


def _supabase_upload(name, data, content_type):
    """Загружает файл в Supabase Storage. Возвращает публичный URL или None (причина — в логе)."""
    def post():
        headers = _supabase_headers(content_type)
        headers['x-upsert'] = 'true'
        return requests.post(f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_BUCKET}/{name}",
                             headers=headers, data=data, timeout=25)
    try:
        resp = post()
        if resp.status_code in (400, 404) and 'ucket not found' in resp.text:
            mk = requests.post(f"{SUPABASE_URL}/storage/v1/bucket",
                               headers=_supabase_headers('application/json'),
                               json={'id': SUPABASE_BUCKET, 'name': SUPABASE_BUCKET, 'public': True}, timeout=15)
            log.info('Создание бакета %s: %s', SUPABASE_BUCKET, mk.status_code)
            resp = post()
        if resp.status_code in (200, 201):
            return f"{SUPABASE_URL}/storage/v1/object/public/{SUPABASE_BUCKET}/{name}"
        log.warning('Supabase upload failed: %s %s', resp.status_code, resp.text[:300])
    except requests.RequestException as e:
        log.warning('Supabase upload error: %s', e)
    return None


def save_image_to_cloud(file_storage, prefix=''):
    """Проверяет картинку, сжимает в WEBP (GIF оставляет как есть) и сохраняет.
    Возвращает URL (Supabase) или имя файла (локально). Бросает ValueError, если это не картинка."""
    raw = file_storage.read()
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except Exception:
        raise ValueError('Не удалось прочитать изображение. Выберите PNG, JPG, GIF или WEBP.')

    stamp = f"{int(time.time())}_{secrets.token_hex(3)}"
    if img.format == 'GIF':
        data, final_name, content_type = raw, f"{prefix}{stamp}.gif", 'image/gif'
    else:
        img = ImageOps.exif_transpose(img)
        img = img.convert('RGBA') if img.mode in ('RGBA', 'LA', 'P') else img.convert('RGB')
        img.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format='WEBP', quality=86, method=4)
        data, final_name, content_type = buf.getvalue(), f"{prefix}{stamp}.webp", 'image/webp'

    if SUPABASE_URL and SUPABASE_KEY:
        public = _supabase_upload(final_name, data, content_type)
        if public:
            return public
        log.warning('Файл сохранён локально: загрузка в Supabase не удалась (см. строки выше). '
                    'На бесплатном хостинге такой файл пропадёт при перезапуске.')

    os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)
    with open(os.path.join(app.config['UPLOAD_FOLDER'], final_name), 'wb') as f:
        f.write(data)
    return final_name


def media_url(value):
    if not value or value.rstrip('/') in PLACEHOLDER_URLS:
        return None
    if value.startswith('http://') or value.startswith('https://'):
        return value
    return url_for('static', filename='uploads/' + value)


# ----------------------------------------------------------------------------
# Модели
# ----------------------------------------------------------------------------
class User(UserMixin, db.Model):
    __tablename__ = 'users'
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(80), unique=True, nullable=False)
    email = db.Column(db.String(160), unique=True, nullable=True)
    password_hash = db.Column(db.String(255), nullable=False)
    is_admin = db.Column(db.Boolean, default=False, nullable=False)
    created_at = db.Column(db.DateTime, default=utcnow)

    comments = db.relationship('Comment', backref='author', lazy=True, cascade='all, delete-orphan')
    likes = db.relationship('Like', backref='user', lazy=True, cascade='all, delete-orphan')

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)


class Tag(db.Model):
    __tablename__ = 'tags'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(80), nullable=False)
    slug = db.Column(db.String(80), unique=True, nullable=False)
    created_at = db.Column(db.DateTime, default=utcnow)


class Work(db.Model):
    __tablename__ = 'works'
    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(200), nullable=False)
    description = db.Column(db.Text, nullable=True, default='')
    image_url = db.Column(db.String(500), nullable=False, default='')
    category = db.Column(db.String(80), nullable=False, default='digital')
    views = db.Column(db.Integer, default=0, nullable=False)
    date = db.Column(db.DateTime, default=utcnow)

    comments = db.relationship('Comment', backref='work', lazy='selectin', cascade='all, delete-orphan')
    likes = db.relationship('Like', backref='work', lazy='selectin', cascade='all, delete-orphan')

    @property
    def category_label(self):
        return get_tag_names().get(self.category) or LEGACY_NAMES.get(self.category) or self.category

    @property
    def like_count(self):
        return len(self.likes)

    @property
    def comment_count(self):
        return len(self.comments)

    def is_liked_by(self, user):
        if not user or not user.is_authenticated:
            return False
        return any(l.user_id == user.id for l in self.likes)

    @property
    def image_src(self):
        return media_url(self.image_url)

    @property
    def hue(self):
        """Оттенок для плейсхолдера, если у работы ещё нет картинки."""
        return (self.id or 0) * 47 % 360

    def to_dict(self):
        return {
            'id': self.id,
            'title': self.title,
            'description': self.description or '',
            'image_src': self.image_src,
            'hue': self.hue,
            'category_label': self.category_label,
            'views': self.views,
            'like_count': self.like_count,
            'comment_count': self.comment_count,
            'is_liked': self.is_liked_by(current_user),
            'date': fmt_dt(self.date, False),
            'iso': iso(self.date),
            'url': url_for('work_detail', work_id=self.id, _external=True),
            'comments': [comment_to_dict(c) for c in
                         sorted(self.comments, key=lambda c: (c.date, c.id), reverse=True)],
        }


class Comment(db.Model):
    __tablename__ = 'comments'
    id = db.Column(db.Integer, primary_key=True)
    work_id = db.Column(db.Integer, db.ForeignKey('works.id'), nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    text = db.Column(db.Text, nullable=False)
    date = db.Column(db.DateTime, default=utcnow)


class Like(db.Model):
    __tablename__ = 'likes'
    id = db.Column(db.Integer, primary_key=True)
    work_id = db.Column(db.Integer, db.ForeignKey('works.id'), nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    __table_args__ = (db.UniqueConstraint('work_id', 'user_id', name='uq_like_work_user'),)


class SiteStatus(db.Model):
    __tablename__ = 'site_status'
    id = db.Column(db.Integer, primary_key=True)
    text = db.Column(db.String(200), nullable=False, default=DEFAULT_STATUS_TEXT)
    updated_at = db.Column(db.DateTime, default=utcnow)


class SupportMessage(db.Model):
    __tablename__ = 'support_messages'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    text = db.Column(db.Text, nullable=False)
    status = db.Column(db.String(20), nullable=False, default='pending')
    created_at = db.Column(db.DateTime, default=utcnow)
    user = db.relationship('User')


class Notification(db.Model):
    __tablename__ = 'notifications'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    text = db.Column(db.String(300), nullable=False)
    created_at = db.Column(db.DateTime, default=utcnow)
    is_read = db.Column(db.Boolean, default=False, nullable=False)


class ChatMessage(db.Model):
    __tablename__ = 'chat_messages'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    sender_is_admin = db.Column(db.Boolean, default=False, nullable=False)
    text = db.Column(db.Text, nullable=True, default='')
    image_filename = db.Column(db.String(500), nullable=True)
    created_at = db.Column(db.DateTime, default=utcnow)
    user = db.relationship('User')

    @property
    def image_src(self):
        return media_url(self.image_filename)


@login_manager.user_loader
def load_user(user_id):
    try:
        return db.session.get(User, int(user_id))
    except (TypeError, ValueError):
        return None


@login_manager.unauthorized_handler
def unauthorized():
    if is_ajax():
        return jsonify({'ok': False, 'error': 'Войдите в аккаунт, чтобы продолжить.', 'login': True}), 401
    flash(login_manager.login_message, 'error')
    target = request.full_path if request.query_string else request.path
    return redirect(url_for('login', next=target))


# ----------------------------------------------------------------------------
# Помощники
# ----------------------------------------------------------------------------
def admin_required(view_func):
    @wraps(view_func)
    def wrapped(*args, **kwargs):
        if not current_user.is_authenticated or not current_user.is_admin:
            abort(403)
        return view_func(*args, **kwargs)
    return wrapped


def slugify(name):
    s = name.strip().lower()
    s = re.sub(r'[^a-zа-я0-9]+', '-', s, flags=re.IGNORECASE | re.UNICODE)
    return s.strip('-') or 'tag'


def is_ajax():
    return (
        request.headers.get('X-Requested-With') == 'XMLHttpRequest'
        or request.accept_mimetypes.best == 'application/json'
    )


def safe_next(target, fallback):
    """Защита от открытого редиректа: разрешаем только переходы внутри сайта."""
    if not target:
        return fallback
    ref = urlparse(request.host_url)
    test = urlparse(urljoin(request.host_url, target))
    if test.scheme in ('http', 'https') and ref.netloc == test.netloc:
        return target
    return fallback


# --- CSRF ---
def csrf_token():
    tok = session.get('_csrf')
    if not tok:
        tok = session['_csrf'] = secrets.token_urlsafe(32)
    return tok


app.jinja_env.globals['csrf_token'] = csrf_token


@app.before_request
def csrf_protect():
    if request.method in ('POST', 'PUT', 'PATCH', 'DELETE'):
        sent = request.form.get('_csrf') or request.headers.get('X-CSRF-Token') or ''
        real = session.get('_csrf') or ''
        if not sent or not real or not hmac.compare_digest(sent.encode(), real.encode()):
            if is_ajax():
                return jsonify({'ok': False, 'error': 'Сессия устарела. Обновите страницу.'}), 400
            abort(400)


# --- Ограничение попыток входа ---
_LOGIN_ATTEMPTS = {}


def login_throttled(ip):
    now = time.time()
    attempts = [t for t in _LOGIN_ATTEMPTS.get(ip, []) if now - t < 300]
    _LOGIN_ATTEMPTS[ip] = attempts
    return len(attempts) >= 8


def login_failed(ip):
    _LOGIN_ATTEMPTS.setdefault(ip, []).append(time.time())


# --- Кэш статуса и вкладок (короткий, сбрасывается при изменениях) ---
_CACHE = {'status': DEFAULT_STATUS_TEXT, 'tags': [], 'ts': 0}
CACHE_TTL = 15


def clear_cache():
    _CACHE['ts'] = 0


def load_cache():
    now = time.time()
    if _CACHE['ts'] and now - _CACHE['ts'] < CACHE_TTL:
        return
    _CACHE['tags'] = [{'id': t.id, 'name': t.name, 'slug': t.slug}
                      for t in Tag.query.order_by(Tag.id).all()]
    s = db.session.get(SiteStatus, 1)
    _CACHE['status'] = s.text if s else DEFAULT_STATUS_TEXT
    _CACHE['ts'] = now


def get_tag_names():
    load_cache()
    return {t['slug']: t['name'] for t in _CACHE['tags']}


def asset(path):
    """Ссылка на статический файл с версией (сбрасывает кэш браузера после обновления)."""
    full = os.path.join(BASE_DIR, 'static', path)
    try:
        v = int(os.path.getmtime(full))
    except OSError:
        v = 0
    return url_for('static', filename=path, v=v)


app.jinja_env.globals['asset'] = asset


def awaiting_reply_count():
    """Для админа: сколько чатов ждут ответа (последнее сообщение — от пользователя)."""
    last_ids = [r[0] for r in db.session.query(db.func.max(ChatMessage.id)).group_by(ChatMessage.user_id).all()]
    if not last_ids:
        return 0
    return ChatMessage.query.filter(ChatMessage.id.in_(last_ids), ChatMessage.sender_is_admin.is_(False)).count()


def chat_badge_count():
    if not current_user.is_authenticated:
        return 0
    if current_user.is_admin:
        return awaiting_reply_count()
    seen = session.get('chat_seen')
    if seen is None:
        session['chat_seen'] = last_chat_id(current_user.id)
        return 0
    return ChatMessage.query.filter(
        ChatMessage.user_id == current_user.id,
        ChatMessage.sender_is_admin.is_(True),
        ChatMessage.id > seen,
    ).count()


def last_chat_id(user_id):
    return db.session.query(db.func.max(ChatMessage.id)).filter_by(user_id=user_id).scalar() or 0


def comment_to_dict(c):
    uid = current_user.id if current_user.is_authenticated else None
    return {
        'id': c.id,
        'author': c.author.username,
        'text': c.text,
        'date': fmt_dt(c.date),
        'iso': iso(c.date),
        'can_delete': bool(uid and (current_user.is_admin or c.user_id == uid)),
    }


def chat_message_to_dict(m):
    return {
        'id': m.id,
        'text': m.text or '',
        'image_url': m.image_src,
        'sender_is_admin': m.sender_is_admin,
        'created_at': fmt_dt(m.created_at),
        'iso': iso(m.created_at),
    }


@app.context_processor
def inject_globals():
    load_cache()
    unread = 0
    chat_unread = 0
    if current_user.is_authenticated:
        unread = Notification.query.filter_by(user_id=current_user.id, is_read=False).count()
        chat_unread = chat_badge_count()
    return {
        'site_status_text': _CACHE['status'],
        'unread_notifications': unread,
        'chat_unread': chat_unread,
        'all_tags': _CACHE['tags'],
    }


@app.after_request
def add_headers(resp):
    resp.headers.setdefault('X-Content-Type-Options', 'nosniff')
    resp.headers.setdefault('Referrer-Policy', 'strict-origin-when-cross-origin')
    if request.path.startswith('/api/') or request.path.startswith('/admin/api/'):
        resp.headers['Cache-Control'] = 'no-store'
    return resp


# ----------------------------------------------------------------------------
# Публичные страницы
# ----------------------------------------------------------------------------
@app.route('/')
def index():
    works = Work.query.order_by(Work.date.desc(), Work.id.desc()).all()
    counts = {}
    for w in works:
        counts[w.category] = counts.get(w.category, 0) + 1
    stats = {
        'works': len(works),
        'likes': sum(len(w.likes) for w in works),
        'views': sum(w.views for w in works),
    }
    return render_template('index.html', works=works, counts=counts, stats=stats,
                           active_filter=request.args.get('cat', 'all'))


def count_view(work_id):
    """Один просмотр на работу за сессию — иначе счётчик накручивается обновлением страницы."""
    seen = session.get('seen_works', [])
    if work_id in seen:
        return
    Work.query.filter_by(id=work_id).update({'views': Work.views + 1})
    db.session.commit()
    session['seen_works'] = (seen + [work_id])[-100:]


@app.route('/work/<int:work_id>')
def work_detail(work_id):
    work = db.session.get(Work, work_id) or abort(404)
    count_view(work_id)
    db.session.refresh(work)
    comments = sorted(work.comments, key=lambda c: (c.date, c.id), reverse=True)

    ids = [r[0] for r in db.session.query(Work.id).order_by(Work.date.desc(), Work.id.desc()).all()]
    pos = ids.index(work_id) if work_id in ids else 0
    prev_work = db.session.get(Work, ids[pos - 1]) if len(ids) > 1 else None
    next_work = db.session.get(Work, ids[(pos + 1) % len(ids)]) if len(ids) > 1 else None
    related = Work.query.filter(Work.category == work.category, Work.id != work.id) \
        .order_by(Work.date.desc()).limit(3).all()
    return render_template('work.html', work=work, comments=comments,
                           prev_work=prev_work, next_work=next_work, related=related)


@app.route('/api/work/<int:work_id>')
def api_work_detail(work_id):
    work = db.session.get(Work, work_id) or abort(404)
    count_view(work_id)
    db.session.refresh(work)
    return jsonify({'ok': True, 'work': work.to_dict()})


@app.route('/work/<int:work_id>/like', methods=['POST'])
@login_required
def toggle_like(work_id):
    work = db.session.get(Work, work_id) or abort(404)
    existing = Like.query.filter_by(work_id=work.id, user_id=current_user.id).first()
    try:
        if existing:
            db.session.delete(existing)
            liked = False
        else:
            db.session.add(Like(work_id=work.id, user_id=current_user.id))
            liked = True
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        liked = True
    count = Like.query.filter_by(work_id=work.id).count()
    return jsonify({'ok': True, 'liked': liked, 'like_count': count})


@app.route('/work/<int:work_id>/comment', methods=['POST'])
@login_required
def add_comment(work_id):
    work = db.session.get(Work, work_id) or abort(404)
    text = (request.form.get('text') or '').strip()

    error = None
    if not text:
        error = 'Комментарий не может быть пустым.'
    elif len(text) > 1000:
        error = 'Комментарий слишком длинный (максимум 1000 символов).'

    if error:
        if is_ajax():
            return jsonify({'ok': False, 'error': error}), 400
        flash(error, 'error')
        return redirect(url_for('work_detail', work_id=work.id) + '#comments')

    c = Comment(work_id=work.id, user_id=current_user.id, text=text)
    db.session.add(c)
    db.session.commit()
    if is_ajax():
        return jsonify({
            'ok': True,
            'comment': comment_to_dict(c),
            'comment_count': Comment.query.filter_by(work_id=work.id).count(),
        })
    flash('Комментарий опубликован.', 'success')
    return redirect(url_for('work_detail', work_id=work.id) + '#comments')


@app.route('/comment/<int:comment_id>/delete', methods=['POST'])
@login_required
def delete_comment(comment_id):
    c = db.session.get(Comment, comment_id) or abort(404)
    if not (current_user.is_admin or c.user_id == current_user.id):
        abort(403)
    work_id = c.work_id
    db.session.delete(c)
    db.session.commit()
    if is_ajax():
        return jsonify({'ok': True, 'comment_count': Comment.query.filter_by(work_id=work_id).count()})
    flash('Комментарий удалён.', 'success')
    return redirect(safe_next(request.form.get('next'), url_for('work_detail', work_id=work_id) + '#comments'))


# ----------------------------------------------------------------------------
# Аккаунт
# ----------------------------------------------------------------------------
USERNAME_RE = re.compile(r'^[\w.\-]{3,32}$', re.UNICODE)


@app.route('/register', methods=['GET', 'POST'])
def register():
    if current_user.is_authenticated:
        return redirect(url_for('index'))
    if request.method == 'POST':
        username = (request.form.get('username') or '').strip()
        email = (request.form.get('email') or '').strip().lower() or None
        password = request.form.get('password') or ''
        password2 = request.form.get('password2') or ''

        error = None
        if not USERNAME_RE.match(username):
            error = 'Имя: 3–32 символа, только буквы, цифры, точка, дефис и подчёркивание.'
        elif email and ('@' not in email or len(email) > 160):
            error = 'Проверьте адрес email.'
        elif len(password) < 6:
            error = 'Пароль должен быть не короче 6 символов.'
        elif password != password2:
            error = 'Пароли не совпадают.'
        elif User.query.filter(db.func.lower(User.username) == username.lower()).first():
            error = 'Такое имя пользователя уже занято.'
        elif email and User.query.filter(db.func.lower(User.email) == email).first():
            error = 'Этот email уже используется.'

        if error:
            flash(error, 'error')
            return render_template('register.html', username=username, email=email or '')

        user = User(username=username, email=email)
        user.set_password(password)
        db.session.add(user)
        db.session.commit()
        login_user(user, remember=True)
        session['chat_seen'] = 0
        flash('Добро пожаловать! Теперь можно лайкать и комментировать.', 'success')
        return redirect(url_for('index'))

    return render_template('register.html', username='', email='')


@app.route('/login', methods=['GET', 'POST'])
def login():
    if current_user.is_authenticated:
        return redirect(url_for('index'))
    if request.method == 'POST':
        ip = request.remote_addr or 'x'
        if login_throttled(ip):
            flash('Слишком много попыток. Подождите пару минут.', 'error')
            return render_template('login.html'), 429
        username = (request.form.get('username') or '').strip()
        password = request.form.get('password') or ''
        user = User.query.filter(db.func.lower(User.username) == username.lower()).first()
        if user and user.check_password(password):
            login_user(user, remember=bool(request.form.get('remember')))
            session['chat_seen'] = last_chat_id(user.id)
            flash('Вы вошли в аккаунт.', 'success')
            return redirect(safe_next(request.args.get('next'), url_for('index')))
        login_failed(ip)
        flash('Неверное имя пользователя или пароль.', 'error')
    return render_template('login.html')


@app.route('/logout', methods=['POST'])
@login_required
def logout():
    logout_user()
    flash('Вы вышли из аккаунта.', 'success')
    return redirect(url_for('index'))


@app.route('/account/password', methods=['GET', 'POST'])
@login_required
def change_password():
    if request.method == 'POST':
        current = request.form.get('current') or ''
        new = request.form.get('password') or ''
        new2 = request.form.get('password2') or ''
        error = None
        if not current_user.check_password(current):
            error = 'Текущий пароль указан неверно.'
        elif len(new) < 6:
            error = 'Новый пароль должен быть не короче 6 символов.'
        elif new != new2:
            error = 'Новые пароли не совпадают.'
        elif new == current:
            error = 'Новый пароль совпадает со старым.'
        if error:
            flash(error, 'error')
            return render_template('password.html')
        current_user.set_password(new)
        db.session.commit()
        flash('Пароль изменён.', 'success')
        return redirect(url_for('index'))
    return render_template('password.html')


@app.route('/support', methods=['GET', 'POST'])
@login_required
def support():
    if request.method == 'POST':
        text = (request.form.get('text') or '').strip()
        pending = SupportMessage.query.filter_by(user_id=current_user.id, status='pending').count()
        if not text:
            flash('Опишите вопрос или проблему перед отправкой.', 'error')
        elif len(text) > 2000:
            flash('Обращение слишком длинное (максимум 2000 символов).', 'error')
        elif pending >= 5:
            flash('У вас уже 5 обращений на рассмотрении. Дождитесь ответа.', 'error')
        else:
            db.session.add(SupportMessage(user_id=current_user.id, text=text))
            db.session.commit()
            flash('Обращение отправлено. Ответ придёт в уведомления.', 'success')
            return redirect(url_for('support'))
    my_messages = SupportMessage.query.filter_by(user_id=current_user.id) \
        .order_by(SupportMessage.created_at.desc()).all()
    return render_template('support.html', my_messages=my_messages)


@app.route('/notifications')
@login_required
def notifications():
    items = Notification.query.filter_by(user_id=current_user.id) \
        .order_by(Notification.created_at.desc(), Notification.id.desc()).limit(100).all()
    unread_ids = {n.id for n in items if not n.is_read}
    if unread_ids:
        Notification.query.filter(Notification.id.in_(unread_ids)).update(
            {'is_read': True}, synchronize_session=False)
        db.session.commit()
    return render_template('notifications.html', items=items, unread_ids=unread_ids)


@app.route('/api/unread')
@login_required
def api_unread():
    count = Notification.query.filter_by(user_id=current_user.id, is_read=False).count()
    return jsonify({'ok': True, 'notifications': count, 'chat': chat_badge_count()})


# ----------------------------------------------------------------------------
# Чат
# ----------------------------------------------------------------------------
def _handle_chat_post(target_user_id, from_admin, redirect_endpoint, **redirect_kwargs):
    text = (request.form.get('text') or '').strip()
    if len(text) > 1000:
        text = text[:1000]
    file = request.files.get('image')
    image_name = None
    error = None
    if file and file.filename:
        if not allowed_file(file.filename):
            error = 'Недопустимый формат файла.'
        else:
            try:
                image_name = save_image_to_cloud(file, prefix='chat_')
            except ValueError as e:
                error = str(e)
    msg = None
    if not error and (text or image_name):
        msg = ChatMessage(user_id=target_user_id, sender_is_admin=from_admin,
                          text=text, image_filename=image_name)
        db.session.add(msg)
        db.session.commit()
    elif not error:
        error = 'Введите сообщение или прикрепите картинку.'

    if is_ajax():
        if error:
            return jsonify({'ok': False, 'error': error}), 400
        return jsonify({'ok': True, 'message': chat_message_to_dict(msg)})
    if error:
        flash(error, 'error')
    return redirect(url_for(redirect_endpoint, **redirect_kwargs))


@app.route('/api/chat/messages')
@login_required
def api_chat_messages():
    after_id = request.args.get('after_id', type=int, default=0)
    messages = ChatMessage.query.filter(
        ChatMessage.user_id == current_user.id, ChatMessage.id > after_id,
    ).order_by(ChatMessage.id.asc()).all()
    if messages:
        session['chat_seen'] = max(session.get('chat_seen') or 0, messages[-1].id)
    return jsonify({'ok': True, 'messages': [chat_message_to_dict(m) for m in messages]})


@app.route('/chat', methods=['GET', 'POST'])
@login_required
def chat():
    if request.method == 'POST':
        return _handle_chat_post(current_user.id, False, 'chat')
    messages = ChatMessage.query.filter_by(user_id=current_user.id).order_by(ChatMessage.id.asc()).all()
    session['chat_seen'] = messages[-1].id if messages else 0
    return render_template('chat.html', messages=messages, other_name='Администратор',
                           send_url=url_for('chat'), is_admin_view=False, target_user=None)


# ----------------------------------------------------------------------------
# Админка
# ----------------------------------------------------------------------------
@app.route('/admin')
@login_required
@admin_required
def admin_dashboard():
    works = Work.query.order_by(Work.date.desc(), Work.id.desc()).all()
    comments = Comment.query.order_by(Comment.date.desc()).limit(50).all()
    tags = Tag.query.order_by(Tag.id).all()
    pending_support = SupportMessage.query.filter_by(status='pending') \
        .order_by(SupportMessage.created_at.desc()).all()
    approved_support = SupportMessage.query.filter_by(status='approved') \
        .order_by(SupportMessage.created_at.desc()).limit(20).all()

    chats = []
    for uid in [r[0] for r in db.session.query(ChatMessage.user_id).distinct().all()]:
        u = db.session.get(User, uid)
        if not u:
            continue
        last = ChatMessage.query.filter_by(user_id=uid).order_by(ChatMessage.id.desc()).first()
        chats.append({'user': u, 'last': last, 'awaiting': bool(last and not last.sender_is_admin)})
    chats.sort(key=lambda c: c['last'].id if c['last'] else 0, reverse=True)

    stats = {
        'works': len(works),
        'users': User.query.count(),
        'comments': Comment.query.count(),
        'likes': Like.query.count(),
        'views': db.session.query(db.func.sum(Work.views)).scalar() or 0,
    }
    return render_template(
        'admin/dashboard.html', works=works, comments=comments, stats=stats, tags=tags,
        pending_support=pending_support, approved_support=approved_support,
        chats=chats, awaiting_count=sum(1 for c in chats if c['awaiting'])
    )


@app.route('/admin/status', methods=['POST'])
@login_required
@admin_required
def admin_update_status():
    text = (request.form.get('status_text') or '').strip()
    if text:
        status = db.session.get(SiteStatus, 1)
        if not status:
            status = SiteStatus(id=1)
            db.session.add(status)
        status.text = text[:200]
        status.updated_at = utcnow()
        db.session.commit()
        clear_cache()
        flash('Статус обновлён.', 'success')
    return redirect(url_for('admin_dashboard') + '#overview')


@app.route('/admin/tags/new', methods=['POST'])
@login_required
@admin_required
def admin_new_tag():
    name = (request.form.get('name') or '').strip()[:80]
    if not name:
        flash('Введите название вкладки.', 'error')
        return redirect(url_for('admin_dashboard') + '#tags')
    slug = slugify(name)[:70]
    base_slug, i = slug, 2
    while Tag.query.filter_by(slug=slug).first():
        slug = f"{base_slug}-{i}"
        i += 1
    db.session.add(Tag(name=name, slug=slug))
    db.session.commit()
    clear_cache()
    flash(f'Вкладка «{name}» создана.', 'success')
    return redirect(url_for('admin_dashboard') + '#tags')


@app.route('/admin/tags/<int:tag_id>/delete', methods=['POST'])
@login_required
@admin_required
def admin_delete_tag(tag_id):
    tag = db.session.get(Tag, tag_id) or abort(404)
    db.session.delete(tag)
    db.session.commit()
    clear_cache()
    flash('Вкладка удалена. Работы остались на сайте.', 'success')
    return redirect(url_for('admin_dashboard') + '#tags')


def _work_form_response(work, tags):
    return render_template('admin/work_form.html', work=work, tags=tags, form=request.form)


@app.route('/admin/work/new', methods=['GET', 'POST'])
@login_required
@admin_required
def admin_new_work():
    tags = Tag.query.order_by(Tag.id).all()
    if request.method == 'POST':
        title = (request.form.get('title') or '').strip()[:200]
        description = (request.form.get('description') or '').strip()
        category = request.form.get('category') or (tags[0].slug if tags else 'digital')
        external_url = (request.form.get('image_url') or '').strip()
        file = request.files.get('image_file')

        image_value = None
        try:
            if file and file.filename:
                if not allowed_file(file.filename):
                    raise ValueError('Недопустимый формат файла.')
                image_value = save_image_to_cloud(file, prefix='work_')
            elif external_url:
                if not external_url.lower().startswith(('http://', 'https://')):
                    raise ValueError('Ссылка должна начинаться с http:// или https://')
                image_value = external_url
        except ValueError as e:
            flash(str(e), 'error')
            return _work_form_response(None, tags)

        if not title or not image_value:
            flash('Укажите название и загрузите фото.', 'error')
            return _work_form_response(None, tags)

        db.session.add(Work(title=title, description=description, category=category, image_url=image_value))
        db.session.commit()
        flash('Работа добавлена.', 'success')
        return redirect(url_for('admin_dashboard') + '#works')

    return render_template('admin/work_form.html', work=None, tags=tags, form={})


@app.route('/admin/work/<int:work_id>/edit', methods=['GET', 'POST'])
@login_required
@admin_required
def admin_edit_work(work_id):
    work = db.session.get(Work, work_id) or abort(404)
    tags = Tag.query.order_by(Tag.id).all()
    if request.method == 'POST':
        title = (request.form.get('title') or '').strip()[:200]
        external_url = (request.form.get('image_url') or '').strip()
        file = request.files.get('image_file')
        try:
            new_image = None
            if file and file.filename:
                if not allowed_file(file.filename):
                    raise ValueError('Недопустимый формат файла.')
                new_image = save_image_to_cloud(file, prefix='work_')
            elif external_url:
                if not external_url.lower().startswith(('http://', 'https://')):
                    raise ValueError('Ссылка должна начинаться с http:// или https://')
                new_image = external_url
        except ValueError as e:
            flash(str(e), 'error')
            return _work_form_response(work, tags)

        if title:
            work.title = title
        work.description = (request.form.get('description') or '').strip()
        work.category = request.form.get('category') or work.category
        if new_image:
            work.image_url = new_image
        db.session.commit()
        flash('Работа обновлена.', 'success')
        return redirect(url_for('admin_dashboard') + '#works')

    return render_template('admin/work_form.html', work=work, tags=tags, form={})


@app.route('/admin/work/<int:work_id>/delete', methods=['POST'])
@login_required
@admin_required
def admin_delete_work(work_id):
    work = db.session.get(Work, work_id) or abort(404)
    db.session.delete(work)
    db.session.commit()
    flash('Работа удалена.', 'success')
    return redirect(url_for('admin_dashboard') + '#works')


@app.route('/admin/support/<int:message_id>/approve', methods=['POST'])
@login_required
@admin_required
def admin_approve_support(message_id):
    msg = db.session.get(SupportMessage, message_id) or abort(404)
    if msg.status != 'approved':
        reply = (request.form.get('reply') or '').strip()
        msg.status = 'approved'
        note = f'Ответ на ваше обращение: {reply}' if reply else 'Ваш отзыв был одобрен'
        db.session.add(Notification(user_id=msg.user_id, text=note[:300]))
        db.session.commit()
        flash('Обращение одобрено, пользователь получил уведомление.', 'success')
    return redirect(url_for('admin_dashboard') + '#support')


@app.route('/admin/support/<int:message_id>/delete', methods=['POST'])
@login_required
@admin_required
def admin_delete_support(message_id):
    msg = db.session.get(SupportMessage, message_id) or abort(404)
    db.session.delete(msg)
    db.session.commit()
    flash('Обращение удалено.', 'success')
    return redirect(url_for('admin_dashboard') + '#support')


@app.route('/admin/api/chat/<int:user_id>/messages')
@login_required
@admin_required
def admin_api_chat_messages(user_id):
    after_id = request.args.get('after_id', type=int, default=0)
    messages = ChatMessage.query.filter(
        ChatMessage.user_id == user_id, ChatMessage.id > after_id,
    ).order_by(ChatMessage.id.asc()).all()
    return jsonify({'ok': True, 'messages': [chat_message_to_dict(m) for m in messages]})


@app.route('/admin/chat/<int:user_id>', methods=['GET', 'POST'])
@login_required
@admin_required
def admin_chat(user_id):
    target_user = db.session.get(User, user_id) or abort(404)
    if request.method == 'POST':
        return _handle_chat_post(target_user.id, True, 'admin_chat', user_id=user_id)
    messages = ChatMessage.query.filter_by(user_id=target_user.id).order_by(ChatMessage.id.asc()).all()
    return render_template('chat.html', messages=messages, other_name=target_user.username,
                           send_url=url_for('admin_chat', user_id=user_id), is_admin_view=True,
                           target_user=target_user)


# ----------------------------------------------------------------------------
# Ошибки
# ----------------------------------------------------------------------------
ERRORS = {
    400: ('Сессия устарела', 'Обновите страницу и повторите действие.'),
    403: ('Доступ закрыт', 'Эта страница доступна только администратору сайта.'),
    404: ('Здесь пусто', 'Такой страницы нет — возможно, работу переместили или удалили.'),
    413: ('Файл слишком большой', 'Максимальный размер загрузки — 12 МБ. Сожмите картинку и попробуйте ещё раз.'),
    429: ('Слишком много попыток', 'Подождите пару минут и попробуйте снова.'),
    500: ('Что-то сломалось', 'Мы уже в курсе. Попробуйте обновить страницу чуть позже.'),
}


def _error_page(code):
    def handler(e):
        if request.path.startswith('/api/') or is_ajax():
            return jsonify({'ok': False, 'error': ERRORS[code][1]}), code
        title, text = ERRORS[code]
        return render_template('errors.html', code=code, title=title, text=text), code
    return handler


for _code in ERRORS:
    app.register_error_handler(_code, _error_page(_code))


# ----------------------------------------------------------------------------
# Инициализация БД
# ----------------------------------------------------------------------------
SEED_WORKS = [
    ('Арт для конкурса', 'digital'),
    ('Первый традиционный арт', 'traditional'),
    ('Исполнил мечту детства', 'photo'),
    ('Новая покупка!!!', 'photo'),
    ('Качок', 'digital'),
    ('картина гуашью за 30 минут', 'traditional'),
    ('Скетчбук', 'traditional'),
    ('Трагг из неуязвимый', 'digital'),
    ('Пейзаж', 'traditional'),
    ('Что-то по аватару', 'digital'),
    ('Незаконченный скетч', 'digital'),
    ('Супер мен)))', 'digital'),
    ('В честь легенды', 'traditional'),
    ('Помни из УЦЦ', 'digital'),
]


def init_db():
    os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)
    with app.app_context():
        try:
            db.create_all()

            if not User.query.filter(db.func.lower(User.username) == DEFAULT_ADMIN_USERNAME.lower()).first():
                admin = User(username=DEFAULT_ADMIN_USERNAME, email=DEFAULT_ADMIN_EMAIL, is_admin=True)
                admin.set_password(DEFAULT_ADMIN_PASSWORD)
                db.session.add(admin)
                db.session.commit()

            if Tag.query.count() == 0:
                for name, slug in DEFAULT_TAGS:
                    db.session.add(Tag(name=name, slug=slug))
                db.session.commit()

            if Work.query.count() == 0:
                for title, category in SEED_WORKS:
                    db.session.add(Work(title=title, description='', category=category, image_url=''))
                db.session.commit()

            if not db.session.get(SiteStatus, 1):
                db.session.add(SiteStatus(id=1, text=DEFAULT_STATUS_TEXT))
                db.session.commit()
        except IntegrityError:
            # несколько воркеров gunicorn стартуют одновременно — второй просто пропускает сид
            db.session.rollback()


init_db()

if app.config['SECRET_KEY'] == DEFAULT_SECRET:
    log.warning('SECRET_KEY не задан — задайте переменную окружения SECRET_KEY перед публикацией!')
if DEFAULT_ADMIN_PASSWORD == 'admin123':
    log.warning('Пароль админа по умолчанию (admin123) — задайте ADMIN_PASSWORD перед публикацией!')

if __name__ == '__main__':
    app.run(debug=os.environ.get('FLASK_DEBUG', '1') == '1', host='127.0.0.1', port=5000)
