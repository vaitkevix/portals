/* SH | valodas LV / RU / EN visām lietotnēm.  © VAITKEVIX
   <script src="https://vaitkevix.cloud/sh/ui/sh-i18n.js?v=1"></script>
   SHI.t('atslēga') → teksts izvēlētajā valodā (trūkstot — latviski).
   HTML: <b data-i18n="nav.today">Šodien</b>, data-i18n-ph="…" (placeholder), data-i18n-aria="…".
   Lietotne pievieno savus vārdus: SHI.add({lv:{…},ru:{…},en:{…}}).
   Valoda glabājas localStorage sh_lang; portāls sūta rāmjiem postMessage({sh:'lang',l}). */
(function () {
  var D = {
    lv: {
      'nav.home': 'Sākums', 'login.h': 'Visas darba lietotnes vienuviet', 'login.ls': 'Viens PIN · telefonā un datorā · gaišā un tumšā tēma', 'login.sub': 'Ienāciet ar savu PIN vai uzņēmuma paroli', 'login.go': 'Ienākt', 'login.guest': 'Esmu pārvaldnieks — tikai apskatīt', 'login.pass': 'Uzņēmuma parole', 'login.withPin': 'Ienākt ar PIN', 'login.withPass': 'Ienākt ar uzņēmuma paroli',
      'home.search': 'Meklēt adresi vai lietotni', 'home.cal': 'Grafiks', 'home.todo': 'Jāizdara tagad', 'home.allok': 'Viss kārtībā — nekas nav jādara steidzami.', 'home.morning': 'Labrīt', 'home.day': 'Labdien', 'home.evening': 'Labvakar',
      'nav.today': 'Šodien', 'nav.objects': 'Objekti', 'nav.apps': 'Lietotnes', 'nav.me': 'Es', 'nav.month': 'Mēnesis', 'nav.main': 'Galvenā izvēlne',
      'back.apps': 'Lietotnes', 'back': 'Atpakaļ',
      'menu.title': 'Izvēlne', 'menu.tour': 'Pamācība — soli pa solim', 'menu.admin': 'Administrēšana', 'menu.dark': 'Tumšais režīms', 'menu.light': 'Gaišais režīms',
      'menu.push': 'Paziņojumi', 'menu.a2hs': 'Pievienot sākuma ekrānam', 'menu.out': 'Iziet', 'menu.lang': 'Valoda', 'menu.adminRole': 'Portāla administrators',
      'app.aizv': 'Aizvietošana', 'app.izv': 'Izvešana', 'app.kais': 'Kaisāmmateriāls', 'app.pers': 'Personāls', 'app.budz': 'Budžets', 'app.pl': 'Zāles pļaušana',
      'app.logi': 'Logu mazgāšana', 'app.sniegs': 'Sniega tīrīšana', 'app.darz': 'Dārzniecība', 'app.stav': 'Stāvvietas', 'app.dl': 'Darba laiks', 'app.ml': 'Mājas lieta', 'app.skait': 'Skaitītāji',
      'st.done': 'Izpildīts', 'st.started': 'Sākts', 'st.notdone': 'Neizpildīts', 'st.problem': 'Problēma', 'st.waiting': 'Gaida', 'st.late': 'Kavēts', 'st.urgent': 'Steidzams', 'st.new': 'Jauns',
      'b.save': 'Saglabāt', 'b.cancel': 'Atcelt', 'b.send': 'Nosūtīt', 'b.photo': 'Pievienot bildi', 'b.photoBefore': 'Bilde pirms', 'b.photoAfter': 'Bilde pēc', 'b.done': 'Atzīmēt izpildītu',
      'b.start': 'Sākt', 'b.finish': 'Pabeigt', 'b.yes': 'Jā', 'b.no': 'Nē', 'b.search': 'Meklēt', 'b.close': 'Aizvērt', 'b.next': 'Tālāk', 'b.approve': 'Apstiprināt',
      'd.today': 'Šodien', 'd.yesterday': 'Vakar', 'd.tomorrow': 'Rīt', 'net.off': 'Nav interneta — saglabāts, aizsūtīsies pats'
    },
    ru: {
      'nav.home': 'Главная', 'login.h': 'Все рабочие приложения в одном месте', 'login.ls': 'Один PIN · на телефоне и компьютере · светлая и тёмная тема', 'login.sub': 'Войдите со своим PIN или паролем компании', 'login.go': 'Войти', 'login.guest': 'Я управляющий — только просмотр', 'login.pass': 'Пароль компании', 'login.withPin': 'Войти с PIN', 'login.withPass': 'Войти с паролем компании',
      'home.search': 'Искать адрес или приложение', 'home.cal': 'График', 'home.todo': 'Сделать сейчас', 'home.allok': 'Всё в порядке — срочного ничего нет.', 'home.morning': 'Доброе утро', 'home.day': 'Добрый день', 'home.evening': 'Добрый вечер',
      'nav.today': 'Сегодня', 'nav.objects': 'Объекты', 'nav.apps': 'Приложения', 'nav.me': 'Я', 'nav.month': 'Месяц', 'nav.main': 'Главное меню',
      'back.apps': 'Приложения', 'back': 'Назад',
      'menu.title': 'Меню', 'menu.tour': 'Инструкция — шаг за шагом', 'menu.admin': 'Администрирование', 'menu.dark': 'Тёмная тема', 'menu.light': 'Светлая тема',
      'menu.push': 'Уведомления', 'menu.a2hs': 'Добавить на главный экран', 'menu.out': 'Выйти', 'menu.lang': 'Язык', 'menu.adminRole': 'Администратор портала',
      'app.aizv': 'Замещение', 'app.izv': 'Вывоз', 'app.kais': 'Посыпочный материал', 'app.pers': 'Персонал', 'app.budz': 'Бюджет', 'app.pl': 'Покос травы',
      'app.logi': 'Мойка окон', 'app.sniegs': 'Уборка снега', 'app.darz': 'Садовые работы', 'app.stav': 'Паркинги', 'app.dl': 'Рабочее время', 'app.ml': 'Дело дома', 'app.skait': 'Счётчики',
      'st.done': 'Выполнено', 'st.started': 'Начато', 'st.notdone': 'Не выполнено', 'st.problem': 'Проблема', 'st.waiting': 'Ожидает', 'st.late': 'Просрочено', 'st.urgent': 'Срочно', 'st.new': 'Новое',
      'b.save': 'Сохранить', 'b.cancel': 'Отмена', 'b.send': 'Отправить', 'b.photo': 'Добавить фото', 'b.photoBefore': 'Фото до', 'b.photoAfter': 'Фото после', 'b.done': 'Отметить выполненным',
      'b.start': 'Начать', 'b.finish': 'Закончить', 'b.yes': 'Да', 'b.no': 'Нет', 'b.search': 'Поиск', 'b.close': 'Закрыть', 'b.next': 'Дальше', 'b.approve': 'Утвердить',
      'd.today': 'Сегодня', 'd.yesterday': 'Вчера', 'd.tomorrow': 'Завтра', 'net.off': 'Нет интернета — сохранено, отправится само'
    },
    en: {
      'nav.home': 'Home', 'login.h': 'All work apps in one place', 'login.ls': 'One PIN · phone and computer · light and dark theme', 'login.sub': 'Sign in with your PIN or company password', 'login.go': 'Sign in', 'login.guest': 'I am a property manager — view only', 'login.pass': 'Company password', 'login.withPin': 'Sign in with PIN', 'login.withPass': 'Sign in with company password',
      'home.search': 'Search address or app', 'home.cal': 'Schedule', 'home.todo': 'To do now', 'home.allok': 'All good — nothing urgent.', 'home.morning': 'Good morning', 'home.day': 'Good afternoon', 'home.evening': 'Good evening',
      'nav.today': 'Today', 'nav.objects': 'Properties', 'nav.apps': 'Apps', 'nav.me': 'Me', 'nav.month': 'Month', 'nav.main': 'Main menu',
      'back.apps': 'Apps', 'back': 'Back',
      'menu.title': 'Menu', 'menu.tour': 'Guide — step by step', 'menu.admin': 'Administration', 'menu.dark': 'Dark mode', 'menu.light': 'Light mode',
      'menu.push': 'Notifications', 'menu.a2hs': 'Add to home screen', 'menu.out': 'Sign out', 'menu.lang': 'Language', 'menu.adminRole': 'Portal administrator',
      'app.aizv': 'Substitution', 'app.izv': 'Waste removal', 'app.kais': 'Gritting material', 'app.pers': 'Staff', 'app.budz': 'Budget', 'app.pl': 'Grass mowing',
      'app.logi': 'Window cleaning', 'app.sniegs': 'Snow clearing', 'app.darz': 'Gardening', 'app.stav': 'Parking garages', 'app.dl': 'Working time', 'app.ml': 'Building file', 'app.skait': 'Meters',
      'st.done': 'Done', 'st.started': 'Started', 'st.notdone': 'Not done', 'st.problem': 'Problem', 'st.waiting': 'Waiting', 'st.late': 'Overdue', 'st.urgent': 'Urgent', 'st.new': 'New',
      'b.save': 'Save', 'b.cancel': 'Cancel', 'b.send': 'Send', 'b.photo': 'Add photo', 'b.photoBefore': 'Photo before', 'b.photoAfter': 'Photo after', 'b.done': 'Mark as done',
      'b.start': 'Start', 'b.finish': 'Finish', 'b.yes': 'Yes', 'b.no': 'No', 'b.search': 'Search', 'b.close': 'Close', 'b.next': 'Next', 'b.approve': 'Approve',
      'd.today': 'Today', 'd.yesterday': 'Yesterday', 'd.tomorrow': 'Tomorrow', 'net.off': 'No internet — saved, will send by itself'
    }
  };
  var LANGS = ['lv'], cbs = [];   // tikai latviešu (2026-12-08); ru/en vārdnīcas paliek, ja kādreiz vajadzēs atpakaļ
  function get() { var l = ''; try { l = localStorage.getItem('sh_lang') || ''; } catch (e) {} return LANGS.indexOf(l) >= 0 ? l : 'lv'; }
  var cur = get();
  function t(k, vars) {
    var s = (D[cur] && D[cur][k]) || D.lv[k] || k;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, n) { return vars[n] != null ? vars[n] : m; });
    return s;
  }
  function apply(root) {
    root = root || document;
    document.documentElement.lang = cur;
    root.querySelectorAll('[data-i18n]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
    root.querySelectorAll('[data-i18n-ph]').forEach(function (el) { el.placeholder = t(el.getAttribute('data-i18n-ph')); });
    root.querySelectorAll('[data-i18n-aria]').forEach(function (el) { el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'))); });
  }
  function set(l, quiet) {
    if (LANGS.indexOf(l) < 0) l = 'lv';
    cur = l; try { localStorage.setItem('sh_lang', l); } catch (e) {}
    apply(); cbs.forEach(function (f) { try { f(l); } catch (e) {} });
    if (!quiet) document.querySelectorAll('iframe').forEach(function (f) { try { f.contentWindow.postMessage({ sh: 'lang', l: l }, location.origin); } catch (e) {} });
  }
  function add(o) { LANGS.forEach(function (l) { if (o[l]) for (var k in o[l]) D[l][k] = o[l][k]; }); apply(); }
  addEventListener('storage', function (e) { if (e.key === 'sh_lang' && e.newValue && e.newValue !== cur) set(e.newValue, true); });
  addEventListener('message', function (e) { if (e.origin === location.origin && e.data && e.data.sh === 'lang') set(e.data.l, true); });
  window.SHI = { t: t, set: set, get: function () { return cur; }, add: add, apply: apply, on: function (f) { cbs.push(f); }, langs: LANGS, names: { lv: 'Latviešu', ru: 'Русский', en: 'English' } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { apply(); }); else apply();
})();
