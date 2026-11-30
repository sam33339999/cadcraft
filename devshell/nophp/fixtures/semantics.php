<?php
// SPDX-License-Identifier: Apache-2.0
// semantics.php — PHP behaviour the converters must copy exactly, beyond what today's templates happen to use
// (devshell/nophp/compare.mjs --semantics runs it with PHP, the Node version and the Go version, byte for byte).
// Only the PHP that inc2js / inc2go understand: no classes, no references.
$__f = [0.1 + 0.2, 1/3, 1e20, 1e14, 1e15, 1e-5, 0.0001, -0.0, 2.5, 100.0, 7/2, 6/3, 3.2, 8.7, -1.5e-7, 123456789012345.678];
foreach ($__f as $__i => $__x) {
    echo $__i, ': ', $__x, ' ', json_encode($__x), ' ', var_export_like($__x), "\n";
}
function var_export_like(mixed $v): string { return is_float($v) ? 'float' : (is_int($v) ? 'int' : gettype_like($v)); }
function gettype_like(mixed $v): string { return is_string($v) ? 'string' : (is_array($v) ? 'array' : (is_bool($v) ? 'bool' : 'null')); }

// json_encode flags, keys that look like numbers, lists vs objects
$__j = ['b' => 1, '10' => 'ten', 'a/b' => "x'y\"z<&>", 'u' => "é 😀 \u{2028} \x01", 'l' => [3, 2, 1], 'e' => [], 'o' => (object)[], 'n' => null, 't' => true];
echo json_encode($__j), "\n";
echo json_encode($__j, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES), "\n";
echo json_encode($__j, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
echo json_encode([1 => 'a', 2 => 'b']), json_encode([0 => 'a', 1 => 'b']), json_encode(['0' => 'x']), "\n";
$__d = json_decode('{"2":"two","1":"one","x":{"y":[1,2.0,3e2]},"":"empty"}', true);
echo json_encode($__d), ' ', count($__d), ' ', implode(',', array_keys($__d)), "\n";
echo json_encode(json_decode('[1,"2",{"a":null}]', true)), ' ', var_export_like(json_decode('nope', true)), "\n";

// arrays: union, merge, slice, filter, map, flip, unique, values, keys, in_array
$__a = ['x' => 1, 5 => 'five', 'y' => 2];
$__b = ['x' => 9, 6 => 'six', 'z' => 3];
echo json_encode($__a + $__b), json_encode(array_merge($__a, $__b)), "\n";
echo json_encode(array_slice([1, 2, 3, 4, 5], 1, 3)), json_encode(array_slice(['a' => 1, 5 => 2, 9 => 3], 1)), "\n";
echo json_encode(array_filter([0, 1, '', 'a', null, '0', [], [0]])), json_encode(array_values(array_filter([3, 0, 4]))), "\n";
echo json_encode(array_map(fn($v) => $v * 2, ['a' => 1, 'b' => 2])), json_encode(array_flip(['a', 'b', 'a'])), "\n";
echo json_encode(array_unique([1, '1', 2, 2.0, 'a', 'A'])), "\n";
$__arr = [];
$__arr[] = 'a';
$__arr[7] = 'b';
$__arr[] = 'c';
$__arr['k']['deep'][] = 'd';
echo json_encode($__arr), ' ', count($__arr), "\n";
$__copy = $__arr;
$__copy[0] = 'changed';
echo $__arr[0], ' ', $__copy[0], "\n";
var_dump_like([in_array('1e1', [10]), in_array('abc', [0]), in_array(null, [0]), in_array('1', [1], true)]);
function var_dump_like(array $x) { foreach ($x as $v) echo $v === true ? 'T' : ($v === false ? 'F' : '?'); echo "\n"; }

// comparisons (PHP 8)
var_dump_like(['abc' == 0, '1' == '01', '10' == '1e1', 100 == '1e2', null == false, [] == false, '0' == false, '' == null, 'a' < 'b', '10' < '9', 10 < '9', '10' < '9a']);
var_dump_like([1 === 1.0, '1' === '1', [1, 2] === [1, 2], [1, 2] === [2 => 1], 0.1 + 0.2 === 0.3, ('abc' <=> 'abd') === -1, (2 <=> 1) === 1]);

// strings
echo strtolower('ÀBC Déf'), '|', strtoupper('àbc'), '|', ucfirst('élan'), '|', trim("  x \n"), '|', rtrim('a//', '/'), '|', ltrim('0012', '0'), "\n";
echo strlen('é'), mb_strlen('é😀'), '|', substr('abcdef', -3, 2), '|', str_replace(['a', 'b'], ['b', 'c'], 'ab'), '|', str_repeat('-=', 3), "\n";
echo implode(',', [1, 2.5, true, null, 'x']), '|', htmlspecialchars("<a href='x'>&amp;\"</a>"), "\n";
$__name = 'World';
$__arr2 = ['k' => 'v', 3 => 'three'];
echo "Hello $__name! {$__arr2['k']} $__arr2[k] $__arr2[3] \$x \x41\101\u{1F600}\t|", "\n";
echo dirname('/a/b/c.txt'), ' ', dirname('/a/b/c.txt', 2), ' ', dirname('a'), ' ', dirname('/a'), ' ', basename('/a/b.json', '.json'), "\n";

// regular expressions
echo preg_match('/^\d+\.\d+$/', "0.12\n"), preg_match('/^\d+\.\d+$/D', "0.12\n"), preg_match('#^a/b$#', 'a/b'), preg_match('/ABC/i', 'xabcx'), "\n";
echo preg_replace('/(\w+)@(\w+)/', '$2 at ${1} \1', 'me@home you@work'), '|', preg_replace('/<!--.*?-->/s', '', "a<!-- x\ny -->b"), "\n";
echo preg_replace_callback('/\{(\w+)\}/', fn($m) => strtoupper($m[1]), 'a {b} c {dd}'), '|', json_encode(preg_split('//u', 'aé😀', -1, PREG_SPLIT_NO_EMPTY)), "\n";
echo json_encode(preg_split('/(-)/', 'a-b--c', -1, PREG_SPLIT_DELIM_CAPTURE | PREG_SPLIT_NO_EMPTY)), json_encode(preg_split('/[-_]/', 'es_mx-x')), "\n";

// numbers
echo round(2.5), round(-2.5), round(1.955, 2), round(3.375, 2), round(80.00000000000001), ' ', (int)'12abc', (int)' 7', (int)'1e3', (float)'1.5e3', ' ', 7 % 3, -7 % 3, intdiv_like(7, 2), "\n";
function intdiv_like(int $a, int $b): int { return (int)($a / $b); }
echo min(3, '2', 5.5), max([1, '10', 9]), min('apple', 'banana'), max(0, -0.5), "\n";
echo 10 / 4, ' ', 10 / 5, ' ', 2 ** 10, ' ', -2 ** 2, ' ', 1 + 2 . '3' + 4, "\n";

// version_compare
foreach ([['0.12', '0.7'], ['0.12', '0.12.0'], ['1.0rc1', '1.0'], ['1.0', '1.0pl1'], ['dev', '0.1'], ['1.0-alpha', '1.0-beta'], ['1.10', '1.9'], ['', '1'], ['1.0.0', '1']] as [$__p, $__q]) {
    echo $__p, '~', $__q, '=', version_compare($__p, $__q), version_compare($__p, $__q, '>=') ? 'ge' : 'lt', ' ';
}
echo "\n";

// closures: values copied in, arrow functions capture by value, static fn, use
$__n = 1;
$__byVal = function () use ($__n) { $__n++; return $__n; };
$__arrow = fn() => $__n + 10;
$__n = 5;
echo $__byVal(), $__byVal(), ' ', $__arrow(), ' ', $__n, "\n";
$__acc = static function (array $xs) { $o = []; foreach ($xs as $k => $v) { if ($v === null) continue; $o[$k] = $v; } return $o; };
echo json_encode($__acc(['a' => 1, 'b' => null, 'c' => 3])), "\n";

// control flow: alt syntax, continue 2, for, list destructuring, nested ternary in parens, ??, ?:, ??=
?>
<ul>
<?php foreach ([[1, 'one'], [2, 'two'], [3, 'three']] as [$__num, $__word]): ?>
<?php if ($__num === 2): continue; endif; ?>
  <li><?= $__num ?>=<?= $__word ?><?php for ($__k = 0; $__k < 3; $__k++): ?><?php if ($__k === 1) continue; ?>[<?= $__k ?>]<?php endfor; ?></li>
<?php endforeach; ?>
</ul>
<?php
foreach ([1, 2, 3] as $__o) {
    foreach (['a', 'b'] as $__in) {
        if ($__in === 'b' && $__o === 2) continue 2;
        if ($__o === 3) break 2;
        echo $__o, $__in, ' ';
    }
    echo '/';
}
echo "\n";
['x' => $__px, 'y' => $__py] = ['y' => 'Y', 'x' => 'X'];
[, $__second] = ['first', 'second'];
echo $__px, $__py, $__second, ' ', $__undefined ?? 'dflt', ' ', $__arr['k']['deep'][0] ?? 'no', ' ', $__arr['nope']['x'] ?? 'missing', ' ', 0 ?: 'zero', ' ', ($__n > 3 ? ($__n > 4 ? 'big' : 'mid') : 'small'), "\n";
$__z = null;
$__z ??= 'set';
$__z ??= 'not again';
$__s = 'a';
$__s .= 'b';
$__cnt = 5;
$__cnt += 2.5;
echo $__z, $__s, $__cnt, isset($__z, $__s) ? 'Y' : 'N', isset($__z, $__nope) ? 'Y' : 'N', empty($__nope) ? 'E' : '', empty('0') ? 'E' : '', "\n";

// warnings as the php command line prints them (into the page)
echo 'before', $__notDefined, 'after', "\n";
$__w = ['a' => 1];
echo $__w['b'], '|', $__w[3], '|', @$__w['c'], "\n";
$__nul = null;
echo $__nul['x'], '|', "\n";
echo 'end', "\n";
