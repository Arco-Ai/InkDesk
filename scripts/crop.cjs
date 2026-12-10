/**
 * 放大看局部（核对文字用）。
 *
 * 截图里 11px 的小字在整张图里根本读不清，而"这行字到底裁没裁"正是最容易出问题的地方。
 * nativeImage 自带 crop + resize，不用装 sharp。
 *
 * 用法：CROP_IN=<png> CROP_OUT=<png> CROP_X CROP_Y CROP_W CROP_H CROP_SCALE
 */
const { app, nativeImage } = require('electron');
const { writeFileSync } = require('node:fs');

const input = process.env.CROP_IN || '';
const out = process.env.CROP_OUT || '';
const x = Number(process.env.CROP_X || 0);
const y = Number(process.env.CROP_Y || 0);
const w = Number(process.env.CROP_W || 400);
const h = Number(process.env.CROP_H || 300);
const scale = Number(process.env.CROP_SCALE || 2);

app.whenReady().then(() => {
  const img = nativeImage.createFromPath(input);
  const size = img.getSize();
  const region = img.crop({
    x: Math.min(x, size.width - 1),
    y: Math.min(y, size.height - 1),
    width: Math.max(1, Math.min(w, size.width - x)),
    height: Math.max(1, Math.min(h, size.height - y)),
  });
  const big = region.resize({ width: Math.round(region.getSize().width * scale), quality: 'best' });
  writeFileSync(out, big.toPNG());
  app.quit();
});
