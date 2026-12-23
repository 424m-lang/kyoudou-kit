// 共同作業ボードのロゴ（M3 ゲーミング）。1 本の線で編んだ三つ葉結びに、線にそって一周する虹色と光をつけた絵。
// メンバーが作った「PBL協働ボード」のアイコン案（M3: 上下逆＋編み方逆。ゲーミングRGB と、虹色が流れる版）から取り入れた。
// 交差点は「なめらかな紫」と同じく、下をくぐる線に小さな切れ目を入れるだけにして、線の太さと光をそろえた。
//
// - 形: 三つ葉結び x = sin t + 2 sin 2t, y = cos t − 2 cos 2t を、100 四方の中に置く（上・左下・右下に輪）。
// - 色: 線にそって色相が一周する（上の輪が水色、左下が黄、右下が赤紫）。shift だけ色をずらすと、虹色が線にそって流れる。
// - 編み方: 3 つの交差点（KNOT.cross の [上を通る t, 下をくぐる t]）で、下の線の幅の中だけに切れ目を入れ、上の線を描き直す。
// - id: 1 つの画面に 2 つ以上置くときは、それぞれ違う id を渡す（SVG の中の部品の名前に使う）。
//
// 同じ部分が、ボードの画面（kit/.kyoudou/board/index.html の「ロゴ（ここから）」）にもある（キットは単独のファイルで動くため）。
// 直すときは両方を同じに直す。テスト（web/test）で、両方が同じであることを確かめている。

// ロゴ（ここから）
var KNOT = { cx: 50, cy: 54.4, s: 9.4, w: 4.1, hue: 2, light: 60, step: 2.5, glow: 6, blur: 2.4, gap: 1.3, reach: 10, cross: [[16, 224], [136, 344], [256, 104]] };
function knotPt(t) {
  t = t * Math.PI / 180;
  return [KNOT.cx + KNOT.s * (Math.sin(t) + 2 * Math.sin(2 * t)), KNOT.cy + KNOT.s * (Math.cos(t) - 2 * Math.cos(2 * t))];
}
function knotNum(n) { return String(Math.round(n * 100) / 100); }
function knotXY(t) { var p = knotPt(t); return knotNum(p[0]) + ' ' + knotNum(p[1]); }
function knotSeg(t0, t1) { // t0 から t1 までを、真ん中の点を通る 2 次ベジェ曲線 1 本で
  var a = knotPt(t0), m = knotPt((t0 + t1) / 2), b = knotPt(t1);
  return 'M' + knotXY(t0) + 'Q' + knotNum(2 * m[0] - (a[0] + b[0]) / 2) + ' ' + knotNum(2 * m[1] - (a[1] + b[1]) / 2) + ' ' + knotXY(t1);
}
function knotLine(t0, t1) { var d = ''; for (var t = t0; t <= t1 + 1e-9; t += 2) d += (d ? 'L' : 'M') + knotXY(t); return d; }
function knotColor(t, shift) { return 'hsl(' + Math.round((((KNOT.hue - t + (shift || 0)) % 360) + 360) % 360) + ',100%,' + KNOT.light + '%)'; }
function knotSvg(o) {
  o = o || {};
  var id = o.id || 'kn', size = o.size || 100, n = Math.round(360 / KNOT.step), segs = '', masks = '', cross = '', i;
  // 線を短い区間に分け、区間ごとに色を付ける（つなぎ目が見えないよう、少し重ねる）
  for (i = 0; i < n; i++) segs += '<path id="' + id + i + '" stroke="' + knotColor((i + 0.5) * KNOT.step, o.shift) + '" d="' + knotSeg(i * KNOT.step, (i + 1) * KNOT.step + 0.8) + '"/>';
  KNOT.cross.forEach(function (c, j) {
    masks += '<mask id="' + id + 'm' + j + '" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><path d="' + knotLine(c[1] - KNOT.reach, c[1] + KNOT.reach) +
      '" fill="none" stroke="#fff" stroke-width="' + knotNum(KNOT.w + 0.6) + '"/></mask>';
    cross += '<path d="' + knotLine(c[0] - KNOT.reach, c[0] + KNOT.reach) + '" stroke="#0c0a10" stroke-width="' + knotNum(KNOT.w + 2 * KNOT.gap) + '" mask="url(#' + id + 'm' + j + ')"/>';
    for (i = Math.floor((c[0] - KNOT.reach) / KNOT.step); i < Math.ceil((c[0] + KNOT.reach) / KNOT.step); i++) cross += '<use href="#' + id + ((i % n + n) % n) + '"/>';
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 100 100" aria-hidden="true">' +
    '<defs><filter id="' + id + 'b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="' + KNOT.blur + '"/></filter>' +
    '<g id="' + id + '">' + segs + '</g>' + masks + '</defs>' +
    (o.bg === false ? '' : '<rect width="100" height="100" rx="22" fill="#0c0a10"/>') +
    '<g fill="none" stroke-width="' + KNOT.w + '"><use href="#' + id + '" stroke-width="' + KNOT.glow + '" filter="url(#' + id + 'b)" opacity=".9"/><use href="#' + id + '"/>' + cross + '</g></svg>';
}
// ロゴ（ここまで）

// タブに出す絵（favicon）
export const FAVICON = 'data:image/svg+xml,' + encodeURIComponent(knotSvg({ size: 64, id: 'fv' }));

export { KNOT, knotColor, knotSvg };
