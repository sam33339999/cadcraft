<?php
// SPDX-License-Identifier: Apache-2.0
/**
 * render.php — the standalone dev shell's page (docs/DEVSHELL.md): one app's ui.inc inside a small app bar, with the
 * shared settings dialog, the help panel and the language catalog, as plain HTML. No site, no database.
 *
 *   php devshell/render.php                    print the page (serve.mjs runs this on every load when php exists)
 *   php devshell/render.php --out index.html   write it (pack.php ships a pre-rendered devshell/index.html, so a
 *                                              clone without PHP still runs; re-render after editing ui.inc)
 *   … --lang es-MX                             choose the language (default: English; when serve.mjs runs it, the
 *                                              cc_lang cookie, then ?lang=, as on the site)
 *   … --edition <version>                      the browser edition's page instead (pack.php --edition browser, 0.4
 *                                              part 2 D.1): every URL relative (the edition mirrors the site's
 *                                              assets/… layout and runs from any folder), no version menu, the
 *                                              build in assets/apps/<slug>/<version>/, libraries pinned, the edition
 *                                              flags in #cc-edition (no library, cloud or handoff; D.4)
 *
 * Layout (a packed app repo):  app/ (the build)  devshell/ (this; site/ = the shell files from getcadcraft.com,
 * app.json = the app's catalog entry and pinned libraries). URLs mirror the site, so the build runs unchanged:
 * /assets/apps/<slug>/dev/… = app/, /assets/vendor/<lib>/<version>/… = pinned libraries, other /assets/… = site/.
 */

declare(strict_types=1);

$args = array_slice($argv ?? [], 1);
$out = null;
$lang = null;                                 // --lang: this language, whatever the request says
$langQuery = getenv('CC_LANG') ?: null;       // ?lang= (serve.mjs)
$langCookie = getenv('CC_LANG_COOKIE') ?: null; // the cc_lang cookie, the choice in Settings › Global (serve.mjs)
$edition = null;
for ($i = 0; $i < count($args); $i++) {
    if ($args[$i] === '--out') $out = $args[++$i] ?? null;
    elseif ($args[$i] === '--lang') $lang = $args[++$i] ?? null;
    elseif ($args[$i] === '--edition') $edition = (string)($args[++$i] ?? '');
}
if ($edition !== null && !preg_match('/^(\d{1,3}\.\d{1,3}(\.\d{1,3})?|dev)$/', $edition)) { fwrite(STDERR, "devshell: --edition needs a version (x.y or dev)\n"); exit(1); }
/** URL root: '/' for the dev shell (serve.mjs mirrors the site), './' for the edition (relative to index.html; import
 *  map values must look like URLs, so never a bare 'assets/…'). */
$R = $edition === null ? '/' : './';

require __DIR__ . '/stubs.php';
require_once __DIR__ . '/site/core/classes/Lang.php';
Lang::$shellDir = __DIR__ . '/site/assets/lang/shell';

$__dev = devshell_app();
$app = $__dev['app'];
$__appDir = realpath(__DIR__ . '/../app') ?: (__DIR__ . '/../app');

/** /assets/vendor/<lib>/current/ → the version this app was packed with (app.json "vendor"); relative in the edition. */
function devshell_pin(mixed $v): mixed
{
    global $R;
    if (is_array($v)) return array_map('devshell_pin', $v);
    if (!is_string($v)) return $v;
    $pins = devshell_app()['vendor'] ?? [];
    $v = preg_replace_callback('#/assets/vendor/([a-z0-9._-]+)/current/#', static fn($m) =>
        '/assets/vendor/' . $m[1] . '/' . ($pins[$m[1]] ?? 'current') . '/', $v);
    return $R === './' ? preg_replace('#^/assets/#', './assets/', $v) : $v;
}

$__manifest = devshell_pin(json_decode((string)@file_get_contents("$__appDir/manifest.json"), true) ?: []);
$__area = $edition === null
    ? ['key' => 'lab', 'name' => 'Dev shell', 'label' => 'Dev shell', 'path' => '/', 'public' => false]
    : ['key' => 'edition', 'name' => 'Browser edition', 'label' => 'Browser edition', 'path' => '', 'public' => true];
$__ver = $edition ?? 'dev';
$__build = [
    'slug' => $app['slug'], 'version' => $__ver, 'label' => $__ver, 'dir' => $__appDir,
    'url' => $R . 'assets/apps/' . $app['slug'] . '/' . $__ver . '/', 'is_dev' => $__ver === 'dev', 'is_current' => $edition !== null, 'current' => $edition,
    'manifest' => $__manifest, 'release' => null,
];
if ($edition !== null || $lang !== null) {
    // The browser edition is rendered once, in English (app-lang-boot.js picks the language in the browser)
    $lang ??= $langQuery;
    Lang::use($__build, $lang !== null && Lang::validLocale($lang) ? $lang : 'en');
} else {
    // The dev shell: as on the site, the cookie first, then ?lang= (Lang::negotiate). The command line has no
    // $_COOKIE or $_GET, so serve.mjs hands them over; the settings dialog reads the same $_COOKIE for its pick.
    if ($langCookie !== null && Lang::validLocale($langCookie)) $_COOKIE[Lang::COOKIE] = $langCookie;
    if ($langQuery !== null && Lang::validLocale($langQuery)) $_GET['lang'] = $langQuery;
    Lang::use($__build);
}
if ($edition !== null) Lang::record();   // app-lang-boot.js swaps the English by the key that printed it (#cc-lang-printed)

$imports = [];
foreach ($__manifest['imports'] ?? [] as $spec => $path) $imports[$spec] = $path;
if (is_file("$__appDir/help/help.js")) $imports['app-help'] = $__build['url'] . 'help/help.js';
$__panels = AppBuilds::panels($__build);
// workspace layouts (0.7 WS.6): the engine is imported as 'cc-workspace'; its modules import each other relatively
$__wsCfg = AppBuilds::hasWorkspaces($__build) ? AppBuilds::workspaceConfig($__build, $app) : null;
// Owner 2026-11-29 ("make [PRO-cad1 Ribbon] the default with the splash, rebuild"): the site's app-shell.inc / app-splash.inc follow .env APP_WS_DEFAULT /
// APP_SPLASH = 0.12 (frozen builds of 0.12 or later). A packed page has no .env, so the same rule is the version here: an edition (browser zip, Studio,
// SuperCad) of 0.12 or later opens on PRO-cad1 when nothing is stored (never under automation) and shows the start-up splash; the dev shell does not.
$__relDefaults = $edition !== null && preg_match('/^\d+\.\d+(\.\d+)?$/', $edition) === 1 && version_compare($edition, '0.12', '>=');
$__wsDefault = ($__relDefaults && $__wsCfg && in_array('pro-cad1', $__wsCfg['layouts'], true)) ? 'pro-cad1' : '';
if ($__wsDefault !== '') $__wsCfg['default'] = $__wsDefault;
// menus, keys and mouse: as the site's import map (AppBuilds::headTags), a module may import the engine by its absolute path
if (AppBuilds::input($__build)) foreach ([AppBuilds::INPUT_ENGINE, AppBuilds::INPUT_SCRIPT] as $__m) $imports[$__m] = $R . ltrim($__m, '/');
// FX.43: as AppBuilds::headTags: Problems' modules by their absolute names; the node editor's adapter imports '/assets/js/app-nodes.js' on first use, so that name must map to the edition's own copy
if (AppBuilds::problems($__build)) foreach (AppBuilds::PROBLEMS_MODULES as $__m) $imports[$__m] = $R . ltrim($__m, '/');
if (AppBuilds::nodes($__build)) $imports[AppBuilds::NODES_SCRIPT] = $R . ltrim(AppBuilds::NODES_SCRIPT, '/');
if ($__wsCfg) { $imports['cc-workspace'] = $R . 'assets/js/app-workspace.js'; foreach ([...AppBuilds::WORKSPACE_MODULES, ...AppBuilds::WORKSPACE_BLOCK_MODULES] as $__m) $imports[$__m] = $R . ltrim($__m, '/'); }
$__site = 'https://getcadcraft.com';
// The edition's own facts for the apps and the shell (0.4 part 2 D.4): features that live only on getcadcraft.com are off.
$__editionData = $edition === null ? null : [
    'edition' => 'browser', 'app' => $app['slug'], 'version' => $edition, 'site' => $__site,
    'library' => false, 'cloud' => false, 'accounts' => false, 'handoff' => false,
];
$__offlineData = $edition === null ? null : [
    'key' => 'edition/' . $app['slug'], 'page' => './', 'sw' => 'sw.js', 'scope' => './',
    'urls' => json_decode((string)@file_get_contents(dirname($__appDir) . '/offline.json'), true) ?: [],   // pack.php stages it beside app/
];

/** The shell's stylesheets (the edition keeps Bootstrap and its icons in assets/vendor/<lib>/<version>/). */
function devshell_shell_css(): array
{
    global $R, $edition;
    $v = devshell_app()['shell'] ?? [];
    return $edition === null
        ? ['/assets/js/bootstrap/current/bootstrap.min.css', '/assets/vendor/bootstrap-icons/current/bootstrap-icons.min.css',
           '/assets/css/tokens.css', '/assets/css/site.css', '/assets/css/app-shell.css', '/assets/css/help.css']
        : ['./assets/vendor/bootstrap/' . $v['bootstrap'] . '/bootstrap.min.css', './assets/vendor/bootstrap-icons/' . $v['bootstrap-icons'] . '/bootstrap-icons.min.css',
           './assets/css/tokens.css', './assets/css/site.css', './assets/css/app-shell.css', './assets/css/help.css'];
}
/** The shell's classic scripts, in order. */
function devshell_shell_js(array $panels, bool $offline): array
{
    global $R, $edition;
    $v = devshell_app()['shell'] ?? [];
    $out = [$edition === null ? '/assets/js/bootstrap/current/bootstrap.bundle.min.js' : './assets/vendor/bootstrap/' . $v['bootstrap'] . '/bootstrap.bundle.min.js',
        $R . 'assets/js/site.js', $R . 'assets/js/app-shell.js', $R . 'assets/js/app-settings.js'];
    if ($panels) $out[] = $R . ltrim(AppBuilds::PANELS_SCRIPT, '/');
    if ($offline) $out[] = $R . 'assets/js/app-offline.js';
    $out[] = $R . 'assets/js/app-palette.js';   // FX.43: the command palette, in every build of the site's page
    // 0.12: the site's app-shell.inc loads these in every build (not dev-only); the desktop and browser editions rendered here missed them, so the app had
    // no Bootstrap tooltips, no About (its Help link did nothing), no tour, and its start card had no small buttons, no close x and no "Don't show this again". Same order as app-shell.inc.
    foreach (['app-about', 'app-newhere', 'app-popfit', 'app-tooltips', 'app-start-tip', 'app-tabs-scroll', 'app-doc-title'] as $__j) $out[] = $R . 'assets/js/' . $__j . '.js';
    return $out;
}

ob_start();
?>
<!doctype html>
<html lang="<?= e(Lang::locale()) ?>"<?= $edition !== null ? ' data-edition="browser"' : '' ?>>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <script>
    (function () {
      var d = document.documentElement, s = null;
      d.classList.add('js');
      try {
        var q = new URLSearchParams(location.search).get('space');
        if (q === 'paper' || q === 'model') { s = q; localStorage.setItem('cc-space', q); }
        else { s = localStorage.getItem('cc-space'); }
      } catch (e) {}
      if (s !== 'paper' && s !== 'model') s = (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'model' : 'paper';
      d.setAttribute('data-space', s);
    })();
  </script>
<?php if ($edition === null): ?>
  <title><?= e($app['name']) ?> — dev shell</title>
<?php else: ?>
  <title><?= e($app['name'] . ' ' . $edition) ?></title>
  <meta name="description" content="<?= e($app['short'] ?? '') ?>">
  <meta name="generator" content="CadCraft browser edition">
<?php endif; ?>
  <link rel="icon" type="image/svg+xml" href="<?= $R ?>favicon.svg">
<?php foreach (devshell_shell_css() as $__c): ?>
  <link rel="stylesheet" href="<?= e($__c) ?>">
<?php endforeach; ?>
<?php if (AppBuilds::input($__build)): /* menus, keys and mouse (0.5 track IP) */ ?>
  <link rel="stylesheet" href="<?= $R ?>assets/css/app-input.css">
<?php endif; ?>
<?php if (AppBuilds::propgrid($__build)): /* shared property grid (0.7 PANEL-COMPACT item 4) */ ?>
  <link rel="stylesheet" href="<?= $R ?>assets/css/app-propgrid.css">
<?php endif; ?>
<?php if (AppBuilds::problems($__build)): /* FX.43: Problems' stylesheet, as the site's headTags */ ?>
  <link rel="stylesheet" href="<?= $R ?>assets/css/app-problems.css">
<?php endif; ?>
<?php if (AppBuilds::extras($__build)): ?>  <link rel="stylesheet" href="<?= $R ?>assets/css/app-tools.css">
<?php endif; ?>
<?php if ($__wsCfg): /* workspace layouts (0.7 WS.6) */ ?>
  <link rel="stylesheet" href="<?= $R ?>assets/css/app-workspace.css">
<?php /* as the site's app-shell.inc: this app's own pick first (cc-workspace-app, Settings › "This app", from 0.12.1), then the one for every app;
     data-cc-ws-paint says which pre-paint frame to show (the .ws-prepaint after the bar; app-shell.css) */ ?>
  <script>(function(){try{if(window.matchMedia&&matchMedia('(max-width: 760px)').matches)return;var w=new URLSearchParams(location.search).get('workspace')||(function(){var m=JSON.parse(localStorage.getItem('cc-workspace-app')||'{}');return m&&typeof m[<?= json_encode($app['slug']) ?>]==='string'?m[<?= json_encode($app['slug']) ?>]:null})()||localStorage.getItem('cc-workspace')<?= $__wsDefault !== '' ? '||(navigator.webdriver?null:' . json_encode($__wsDefault) . ')' : '' ?>;if(w==='live')w='docked';var ok=<?= json_encode($__wsCfg['layouts']) ?>.indexOf(w)>=0||/^addon:/.test(w||'');if(!ok&&/^file:[a-z][a-z0-9-]{1,39}$/.test(w||'')){var f=JSON.parse(localStorage.getItem('cc-workspace-files')||'{}');ok=!!f&&typeof f[w.slice(5)]==='string';}if(ok)document.documentElement.setAttribute('data-cc-ws-boot',w);if(ok)document.documentElement.setAttribute('data-cc-ws-paint',["pro-cad1","pro-cad2","pro-cad3","pro-cad4"].indexOf(w)>=0?'pro':'plain')}catch(e){}})()</script>
<?php endif; ?>
<?php foreach ($__manifest['css'] ?? [] as $c): ?>
  <link rel="stylesheet" href="<?= e($__build['url'] . $c) ?>">
<?php endforeach; ?>
  <script type="importmap"><?= json_embed(['imports' => (object)$imports]) ?></script>
<?php if (!empty($__manifest['module'])): ?>
  <script type="module" src="<?= e($__build['url'] . $__manifest['module']) ?>"></script>
<?php endif; ?>
<?php if ($__wsCfg): /* as the site's app-shell.inc with .env APP_WS_EDIT=1 (on every build since the 0.10 go-live): the layouts' move / close grips, Settings' style picker */ ?>
  <script>document.documentElement.setAttribute("data-cc-ws-edit","1")</script>
<?php endif; ?>
</head>
<?php /* The site's bar (app-bar.inc) since 0.10.1: body.shell-bar-next, the CadCraft mark, Find and the More menu. app-shell.js / app-shell.css /
   app-phone.js already follow body.shell-bar-next; the workspace title bars (PRO-cad1 …) copy .app-bar-mark (app-workspace.js brandEl). */ ?>
<body class="app-shell layer-<?= e($app['layer'] ?? 'red') ?> shell-bar-next<?= ($__build['is_dev'] || version_compare((string)$__ver, '0.12.1', '>=')) ? ' shell-lab' : '' /* FX.692: as app-shell.inc, releases from 0.12.1 carry what was built under this class */ ?>">
<?php if ($__relDefaults && is_file(__DIR__ . '/site/core/components/app-splash.inc')) {   /* the start-up splash (owner 2026-11-27 / 2026-11-29), first in <body> as on the site */
    if (!function_exists('env')) { function env(string $k, mixed $d = null): mixed { return $k === 'APP_SPLASH' ? '1' : $d; } }
    require __DIR__ . '/site/core/components/app-splash.inc';
} ?>
<header class="app-bar">
  <span class="app-bar-mark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path d="M16 1.5v8M16 22.5v8M1.5 16h8M22.5 16h8" stroke="currentColor" stroke-width="2" stroke-linecap="square" fill="none"/><rect x="10" y="10" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6"/></svg></span>
  <div class="app-bar-name">
    <span class="layer-swatch" aria-hidden="true"></span>
    <span><?= e($app['name']) ?></span>
<?php if ($edition === null): ?>
    <span class="app-bar-area">Dev shell</span>
<?php else: ?>
    <span class="app-bar-area"><?= Lang::e('shell.bar.edition') ?></span>
    <span class="app-bar-area app-bar-version"><?= e($edition) ?></span>
<?php endif; ?>
  </div>
<?php if ($__relDefaults): /* FX.86 boot chip: app-boot.js names each file and takes the splash away when the app has settled (as app-bar.inc) */
    $__bootWords = []; foreach (['lang', 'engine', 'view3d', 'layout', 'addons', 'library', 'input', 'devices', 'help', 'menus', 'account', 'app', 'draw', 'file', 'mount', 'page'] as $__bk) $__bootWords['shell.boot.' . $__bk] = Lang::t('shell.boot.' . $__bk); ?>
  <span class="app-bar-boot" data-boot data-boot-words="<?= e((string)json_encode($__bootWords, JSON_UNESCAPED_UNICODE)) ?>" role="status" aria-live="polite"><svg class="app-bar-boot-clock" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 4v4l2.6 1.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="app-bar-boot-label"><?= Lang::e('shell.bar.starting') ?></span><small class="app-bar-boot-step" data-boot-step><?= Lang::e('shell.boot.page') ?></small></span>
  <script src="<?= $R ?>assets/js/app-boot.js"></script>
<?php endif; ?>
  <span class="app-bar-links" aria-hidden="true"></span>
  <button type="button" class="app-bar-btn app-bar-palette" data-palette-open aria-haspopup="dialog" hidden><i class="bi bi-search" aria-hidden="true"></i><span class="app-bar-btn-label"><?= Lang::e('shell.palette.button') ?></span></button>
  <button type="button" class="app-bar-btn app-bar-help" data-help-open aria-expanded="false" title="Help (F1)" hidden><i class="bi bi-question-circle" aria-hidden="true"></i><span class="app-bar-btn-label">Help</span></button>
<?php if ($__offlineData !== null): ?>
  <button type="button" class="app-bar-btn app-bar-offline" data-offline aria-live="polite" hidden><i class="bi bi-cloud-arrow-down" aria-hidden="true"></i><span class="app-bar-btn-label" data-offline-label><?= Lang::e('shell.offline.save') ?></span></button>
<?php endif; ?>
  <button type="button" class="app-bar-btn app-bar-settings" data-settings-open aria-haspopup="dialog" aria-expanded="false" title="Settings (Ctrl+,)" hidden><i class="bi bi-gear" aria-hidden="true"></i><span class="app-bar-btn-label">Settings</span></button>
  <button type="button" class="app-bar-fs" data-fs-cycle aria-pressed="false" hidden><i class="bi bi-fullscreen" aria-hidden="true"></i><span class="app-bar-fs-label">Full screen</span></button>
  <details class="app-bar-more" data-bar-more>
    <summary title="<?= Lang::e('shell.bar.more.title') ?>"><i class="bi bi-three-dots-vertical app-bar-more-dots" aria-hidden="true"></i><i class="bi bi-list app-bar-more-burger" aria-hidden="true"></i><span class="visually-hidden"><?= Lang::e('shell.bar.more') ?></span></summary>
    <div class="app-bar-more-menu">
      <a class="app-bar-more-item" href="<?= e($__site) ?>/"<?= $edition !== null ? ' target="_blank" rel="noopener"' : '' ?>><i class="bi bi-house" aria-hidden="true"></i> <?= Lang::e('shell.bar.home') ?></a>
      <button type="button" class="app-bar-more-item app-bar-more-find" data-bar-more-click="[data-palette-open]"><i class="bi bi-search" aria-hidden="true"></i> <?= Lang::e('shell.palette.button') ?></button>
    </div>
  </details>
  <script>
  (function () {
    /* as the site's app-bar.inc: closes on a click elsewhere or Esc; on a phone (the burger) it lists the bar buttons the CSS folds away */
    var d = document.querySelector('[data-bar-more]');
    if (!d) return;
    document.addEventListener('click', function (ev) { if (d.open && !d.contains(ev.target)) d.open = false; });
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && d.open) { d.open = false; d.querySelector('summary').focus(); } });
    var folded = function () { var s = d.querySelector('summary'); return !!(s && s.querySelector('.app-bar-more-burger') && getComputedStyle(s.querySelector('.app-bar-more-burger')).display !== 'none'); };
    var mirror = function () {
      var menu = d.querySelector('.app-bar-more-menu'); if (!menu) return;
      [].forEach.call(menu.querySelectorAll('[data-bar-mirror]'), function (n) { n.remove(); });
      if (!folded()) return;
      var anchor = menu.querySelector('.app-bar-more-find') || menu.firstElementChild, after = anchor;
      var add = function (icon, label, extra, onClick, pressed) {
        var it = document.createElement('button');
        it.type = 'button'; it.className = 'app-bar-more-item'; it.setAttribute('data-bar-mirror', '');
        if (pressed) it.setAttribute('aria-pressed', 'true');
        if (icon) { var i = document.createElement('i'); i.className = icon; i.setAttribute('aria-hidden', 'true'); it.append(i, ' '); }
        it.append(label);
        if (extra) { var n = document.createElement('span'); n.className = 'n'; n.textContent = extra; it.append(n); }
        it.addEventListener('click', function () { d.open = false; onClick(); });
        if (after && after.parentNode === menu) after.after(it); else menu.prepend(it);
        after = it;
      };
      var bar = d.closest('.app-bar');
      [].forEach.call(bar.querySelectorAll(':scope > button'), function (b) {
        if (b.hidden || b.hasAttribute('data-tool-open') || b.hasAttribute('data-palette-open')) return;
        var ic = b.querySelector('i.bi'), lab = b.querySelector('.app-bar-btn-label, .app-bar-fs-label, [data-offline-label]');
        var text = ((lab && lab.textContent) || b.getAttribute('aria-label') || b.getAttribute('title') || b.getAttribute('data-bs-original-title') || '').trim();
        if (!text) return;
        var cnt = b.querySelector('[data-problems-count]'), extra = cnt ? cnt.textContent.trim() : '';
        add(ic ? ic.className : '', text, extra, function () { b.click(); }, b.getAttribute('aria-expanded') === 'true' || b.getAttribute('aria-pressed') === 'true');
      });
    };
    d.addEventListener('toggle', function () { if (d.open) mirror(); });
    d.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-bar-more-click]');
      if (!b) return;
      d.open = false;
      var real = document.querySelector(b.getAttribute('data-bar-more-click'));
      if (real) real.click();
    });
  })();
  </script>
</header>
<?php if ($__wsCfg):
    /* as the site's app-prepaint.inc: the layout's frame under the bar while its code loads (app-shell.css .ws-prepaint), gone when the engine drops
       data-cc-ws-boot. The drawing area as the app's empty view looks (grid · axes · planes · plain) and the room for a docked command line; the
       script replays the frame app-boot.js measured at the last start (localStorage cc-ws-frame). */
    $__pp = ['cadcraft' => ['grid', '4.625rem'], 'modelcraft' => ['axes', '0rem'], 'partcraft' => ['planes', '0rem']][$app['slug']] ?? ['plain', '0rem']; ?>
<div class="ws-prepaint" aria-hidden="true" data-pp-view="<?= e($__pp[0]) ?>" style="--pp-cmd:<?= e($__pp[1]) ?>">
  <span class="pp-tabs"></span><span class="pp-ribbon"></span><span class="pp-options"></span>
  <span class="pp-left"><i></i></span><span class="pp-view"><i></i></span><span class="pp-right"><i></i></span>
  <span class="pp-cmd"></span><span class="pp-status"></span>
</div>
<script>(function(){try{
  var H=document.documentElement,w=H.getAttribute('data-cc-ws-boot'),pp=document.currentScript.previousElementSibling;if(!w||!pp)return;
  var all=JSON.parse(localStorage.getItem('cc-ws-frame')||'{}')||{},key=location.pathname.split('/').slice(1,3).join('/')+'|'+w+'|'+(H.getAttribute('data-space')||'')+(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'d':'l'),f=all[key];
  if(!f||!f.boxes||!f.boxes.length||!(f.vw>0)||!(f.vh>0))return;
  var top=f.top||0,vh=f.vh-top,html='';
  for(var i=0;i<f.boxes.length;i++){var b=f.boxes[i],s='',r=f.vw-b.l-b.w,t=b.t-top,bo=f.vh-b.t-b.h;
    if(b.w>f.vw*0.5)s+='left:'+b.l+'px;right:'+r+'px;';else if(b.l+b.w/2<f.vw/2)s+='left:'+b.l+'px;width:'+b.w+'px;';else s+='right:'+r+'px;width:'+b.w+'px;';
    if(b.h>vh*0.5)s+='top:'+t+'px;bottom:'+bo+'px;';else if(t+b.h/2<vh/2)s+='top:'+t+'px;height:'+b.h+'px;';else s+='bottom:'+bo+'px;height:'+b.h+'px;';
    s+='background-color:'+b.c+';';if(b.bt)s+='border-top:1px solid '+b.bt+';';if(b.br)s+='border-right:1px solid '+b.br+';';if(b.bb)s+='border-bottom:1px solid '+b.bb+';';if(b.bl)s+='border-left:1px solid '+b.bl+';';
    html+='<span class="pp-box'+(b.v?' pp-grid':'')+'" style="'+s.replace(/[<>"]/g,'')+'"></span>';}
  pp.innerHTML=html;pp.className='ws-prepaint is-replay';pp.style.top=top+'px';pp.style.backgroundColor=String(f.bg||'').replace(/[<>"]/g,'');H.setAttribute('data-cc-frame','1');
}catch(e){}})()</script>
<?php endif; ?>
<?php require "$__appDir/ui.inc"; ?>
<?php require __DIR__ . '/site/core/components/app-settings.inc'; ?>
<aside class="help-panel" data-help-panel role="complementary" aria-label="Help" data-os-default="windows"<?= $edition !== null ? ' data-site="' . e($__site) . '"' : '' ?> hidden></aside>
<?php /* as the site's app-about.inc: "About <app>" (app-about.js; Help › About, window 'cc-about-open'). In an edition the help panel's data-site makes
   app-about.js hide the form and link to the site's support page instead (a static page cannot post it), so the site's _csrf and honeypot are left out.
   Its links are the site's full addresses, not the site's "/support" + data-about-site (which app-about.js prefixes): an edition may have no
   absolute paths (edition.mjs), and that prefix would then be doubled. */
$__siteHost = preg_replace('~^[a-z]+://~', '', $__site); ?>
<dialog class="about-dialog" data-about aria-labelledby="cc-about-title" data-support="/support" data-app="<?= e($app['slug']) ?>" data-name="<?= e($app['name']) ?>">
  <div class="about-head">
    <span class="about-brand"><span class="about-mark" data-about-mark aria-hidden="true"></span>
      <h2 id="cc-about-title"><?= Lang::e('shell.about.title', ['app' => $app['name']]) ?></h2></span>
    <button type="button" class="help-icon" data-about-close aria-label="<?= Lang::e('shell.about.close') ?>" title="<?= Lang::e('shell.about.close') ?>"><i class="bi bi-x-lg" aria-hidden="true"></i></button>
  </div>
  <dl class="about-facts" data-about-facts>
    <dt><?= Lang::e('shell.about.app') ?></dt><dd><?= e($app['name']) ?></dd>
    <dt><?= Lang::e('shell.about.edition') ?></dt><dd data-about-edition><?= Lang::e('shell.about.edition.web') ?></dd>
    <dt><?= Lang::e('shell.about.version') ?></dt><dd data-about-version><?= e((string)($edition ?? $__ver)) ?></dd>
    <dt><?= Lang::e('shell.about.home') ?></dt><dd><a href="<?= e($__site) ?>/" target="_blank" rel="noopener"><?= e($__siteHost) ?></a></dd>
  </dl>
  <h3 class="about-sub"><?= Lang::e('shell.about.report') ?></h3>
  <form class="about-form" data-about-form method="post" action="<?= e($__site) ?>/api/contact" enctype="multipart/form-data" novalidate>
    <input type="hidden" name="form_id" value="contact">
    <input type="hidden" name="return" value="/support">
    <input type="hidden" name="topic" value="bug">
    <input type="hidden" name="message" data-about-message>
    <div class="about-row">
      <label><span><?= Lang::e('shell.about.name') ?></span><input type="text" name="name" required maxlength="120" autocomplete="name" value=""></label>
      <label><span><?= Lang::e('shell.about.email') ?></span><input type="email" name="email" required maxlength="190" autocomplete="email" value=""></label>
    </div>
    <label><span><?= Lang::e('shell.about.what') ?></span><textarea data-about-text required maxlength="4200" rows="5" placeholder="<?= Lang::e('shell.about.what.hint') ?>"></textarea></label>
    <fieldset class="about-assist" data-about-assist hidden>
      <label class="about-check"><input type="checkbox" data-about-steps checked> <span><?= Lang::e('shell.about.assist.steps') ?></span></label>
      <details class="about-see"><summary><?= Lang::e('shell.about.assist.steps.see') ?></summary><pre data-about-steps-view></pre></details>
      <label class="about-check"><input type="checkbox" data-about-excerpt> <span><?= Lang::e('shell.about.assist.excerpt') ?></span></label>
      <details class="about-see"><summary><?= Lang::e('shell.about.assist.excerpt.see') ?></summary><pre data-about-excerpt-view></pre></details>
      <p class="about-hint"><?= Lang::e('shell.about.assist.note') ?></p>
    </fieldset>
    <p class="about-status" role="status" data-about-status hidden></p>
    <p class="about-status" data-about-followed hidden><a href="<?= e($__site) ?>/suggest" data-about-follow target="_blank" rel="noopener"><?= Lang::e('shell.about.assist.follow') ?></a></p>
    <div class="about-foot">
      <button type="submit" class="btn-plot" data-about-send><?= Lang::e('shell.about.send') ?></button>
      <a href="<?= e($__site) ?>/support" target="_blank" rel="noopener"><?= Lang::e('shell.about.support') ?></a>
    </div>
    <p class="about-hint"><?= Lang::e('shell.about.privacy') ?></p>
  </form>
  <p class="about-offline" data-about-offline hidden><?= Lang::e('shell.about.offline') ?> <a href="<?= e($__site) ?>/support" target="_blank" rel="noopener"><?= e($__siteHost) ?>/support</a></p>
</dialog>
<?php /* as the site's app-newhere.inc: "I'm new…", the short tour for a first start (app-newhere.js fills the steps) */ ?>
<aside class="newhere tour-toast" data-newhere popover="manual" role="dialog" aria-modal="false" aria-labelledby="nh-title" data-app="<?= e($app['slug']) ?>" data-name="<?= e($app['name']) ?>">
  <div class="nh-head">
    <p class="nh-step" data-newhere-step></p>
    <button type="button" class="help-icon" data-newhere-close aria-label="<?= Lang::e('shell.newhere.close') ?>" title="<?= Lang::e('shell.newhere.close') ?>"><i class="bi bi-x-lg" aria-hidden="true"></i></button>
  </div>
  <h2 class="nh-title" id="nh-title" data-newhere-title><?= Lang::e('shell.newhere.title') ?></h2>
  <div class="nh-body" data-newhere-body></div>
  <ol class="nh-dots" data-newhere-dots aria-hidden="true"></ol>
  <div class="nh-foot">
    <button type="button" class="nh-btn nh-quiet" data-newhere-skip><?= Lang::e('shell.newhere.skip') ?></button>
    <span class="nh-grow"></span>
    <button type="button" class="nh-btn" data-newhere-back hidden><?= Lang::e('shell.newhere.back') ?></button>
    <button type="button" class="nh-btn nh-primary" data-newhere-next><?= Lang::e('shell.newhere.next') ?></button>
  </div>
</aside>
<div class="newhere-ring" data-newhere-ring popover="manual" aria-hidden="true"></div>
<?= Lang::bootTag() ?>
<?php if ($__editionData !== null): ?>
<script type="application/json" id="cc-edition"><?= json_embed($__editionData) ?></script>
<script type="application/json" id="cc-offline"><?= json_embed($__offlineData) ?></script>
<?= Lang::printedTag() ?>
<script src="<?= $R ?>assets/js/app-lang-boot.js"></script>
<?php endif; ?>
<?php foreach (devshell_shell_js($__panels, $__offlineData !== null) as $__s): ?>
<script src="<?= e($__s) ?>" defer></script>
<?php endforeach; ?>
<?php if (($__phone = AppBuilds::phone($__build)) !== null): /* phones and fold phones (0.5 track PH) */ ?>
<script type="application/json" id="cc-phone"><?= json_embed(['app' => $app['slug'], 'phone' => (object)$__phone]) ?></script>
<script src="<?= $R ?>assets/js/app-phone.js" defer></script>
<?php endif; ?>
<?php if ($__build['is_dev'] || version_compare((string)$__ver, '0.12.1', '>=')): /* FX.43 + FX.689: as app-shell.inc, lab builds and releases from 0.12.1: the full-screen crosshair, the toolbars torn into their own window, the "menus don't fit" question, units on import */ ?>
<script src="<?= $R ?>assets/js/app-crosshair.js" defer></script>
<script type="module" src="<?= $R ?>assets/js/app-toolbar-tear.js"></script>
<script type="module" src="<?= $R ?>assets/js/app-fit.js"></script>
<script type="module" src="<?= $R ?>assets/js/app-import-units.js"></script>
<?php endif; ?>
<script type="module" src="<?= $R ?>assets/js/help-panel.js"></script>
<?php if ($__wsCfg): ?>
<script type="application/json" id="cc-workspace"><?= json_embed($__wsCfg) ?></script>
<?php endif; ?>
<?php if (AppBuilds::propgrid($__build)): ?>
<script src="<?= $R ?>assets/js/app-propgrid.js" defer></script>
<?php endif; ?>
<?php if ($__input = AppBuilds::input($__build)): ?>
<script type="application/json" id="cc-input"><?= json_embed(['app' => $app['slug'], 'appName' => $app['name'], 'registry' => $__input, 'lab' => ($__build['is_dev'] || version_compare((string)$__ver, '0.12.1', '>='))]) ?></script>
<script type="module" src="<?= $R ?>assets/js/app-input-ui.js"></script>
<?php endif; ?>
<?php if (AppBuilds::hardware($__build)): /* hardware specs (0.7 HW.2): same report and switch as the site; desktop opt-in */ ?>
<script type="application/json" id="cc-hardware"><?= json_embed(['app' => $app['slug'], 'build' => (string)$__ver]) ?></script>
<script type="module" src="<?= $R ?>assets/js/app-hardware.js"></script>
<?php endif; ?>
<?php if (AppBuilds::problems($__build)): /* FX.43: Problems, as app-shell.inc prints it (panel 1 = frozen releases, 2 = dev builds) */ ?>
<script type="application/json" id="cc-problems"><?= json_embed(['app' => $app['slug'], 'appName' => $app['name'], 'panel' => ($__build['is_dev'] || version_compare((string)$__ver, '0.12.1', '>=')) ? 2 : 1]) ?></script>
<script type="module" src="<?= $R ?>assets/js/app-problems.js"></script>
<?php endif; ?>
<?php if (AppBuilds::devices($__build)): /* input devices (0.8 Track ID): same module and settings as the site */ ?>
<script type="application/json" id="cc-devices"><?= json_embed(['app' => $app['slug'], 'appName' => $app['name']]) ?></script>
<script type="application/json" id="cc-pen"><?= json_embed(['on' => true]) ?></script><?php /* the pen (app-pen.js, loaded by app-devices-ui.js): on, as the site's .env PEN_SHARED=1 */ ?>
<script type="module" src="<?= $R ?>assets/js/app-devices-ui.js"></script>
<?php endif; ?>
<?php if (is_file($__appDir . '/addons.js') && ($__manifest['addons'] ?? null) !== 'own'): /* FX.43: the shell's add-on boot for builds with the loader and no loader start of their own, as app-shell.inc. It works offline: bundled add-ons and packages added from a file; its licence files make no call (a paid item needs the entitlement a signed-in site gives, and says so). */ ?>
<script type="application/json" id="cc-addons"><?= json_embed(['app' => $app['slug'], 'appName' => $app['name'], 'build' => $__build['url'], 'bundled' => is_file($__appDir . '/addons/index.json'),
    'apiVersion' => AppBuilds::problems($__build) ? (($__build['is_dev'] || version_compare((string)$__ver, '0.12.1', '>=')) ? '1.5' : (version_compare((string)$__ver, '0.9', '>=') ? '1.4' : '1.3'))   /* FX.693 (owner 2026-11-30): 1.5 from 0.12.1, as app-shell.inc */ : '1.0']) ?></script>
<script type="module" src="<?= $R ?>assets/js/app-addons.js"></script>
<?php endif; ?>
<?php if ($edition !== null && is_file($__appDir . '/addons.js')): /* AK.1: the account's add-ons in a packed page; idle until Studio sets window.ccEdition = 'desktop' (app-addons-account-mount.js) */ ?>
<script type="application/json" id="cc-addons-account"><?= json_embed(['app' => $app['slug'], 'build' => $__build['url'], 'site' => $__site, 'edition' => 'custom', 'paid' => []]) ?></script>
<script type="module" src="<?= $R ?>assets/js/app-addons-account-mount.js"></script>
<?php endif; ?>
<?php foreach (AppBuilds::extras($__build) as $__x): /* round 2 shell_PART_2: calc sheets, design reasons, running totals, lessons: same modules as the site */ ?>
<script type="application/json" id="cc-<?= $__x ?>"><?= json_embed(['app' => $app['slug'], 'appName' => $app['name']]) ?></script>
<script type="module" src="<?= $R ?>assets/js/app-<?= $__x ?>.js"></script>
<?php endforeach; ?>
</body>
</html>
<?php
$html = (string)ob_get_clean();
if ($out !== null) {
    if (file_put_contents($out, $html) === false) { fwrite(STDERR, "devshell: cannot write $out\n"); exit(1); }
    fwrite(STDERR, "devshell: wrote $out (" . strlen($html) . " bytes, " . Lang::locale() . ")\n");
} else {
    echo $html;
}
