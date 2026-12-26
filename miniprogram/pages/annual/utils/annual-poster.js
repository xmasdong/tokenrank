const { themeFor, drawLandscape } = require('./annual-art');
const { drawCodeBadge } = require('../../../utils/share-code');
const { annualView } = require('./annual');

const WIDTH = 1000, HEIGHT = 1400, COVER_HEIGHT = 800;
const seedFor = v => (v.summary.tokens % 2147483647) + v.year * 13 + v.summary.active_days;

function drawAnnualPoster(ctx, { record, theme, codeImage, avatarImage, cover = false }) {
  const v = annualView(record.usage);
  if (!codeImage || !v.hasData || record.style !== 'annual') throw new Error('年度记录或小程序码尚未就绪');
  const { id, ink, paper, accent, ground } = themeFor(theme);
  const rail = id === 'rail', h = cover ? COVER_HEIGHT : HEIGHT;
  const name = record.user.nickname || 'AI 玩家';
  const text = (s, x, y, size, color, weight = 500, max = 900, align = 'left', ellipsize = false) => {
    ctx.fillStyle = color; ctx.textBaseline = 'alphabetic'; ctx.textAlign = align;
    const font = n => { ctx.font = weight + ' ' + n + 'px "Avenir Next", "PingFang SC", "Helvetica Neue", sans-serif'; };
    font(size);
    const measured = ctx.measureText(s).width;
    if (measured > max) {
      // Keep every digit for large totals. Only names may be ellipsized.
      font(size * Math.max(ellipsize ? .74 : 0, .985 * max / measured));
    }
    if (ellipsize && ctx.measureText(s).width > max) {
      const chars = Array.from(s);
      while (chars.length && ctx.measureText(chars.join('') + '…').width > max) chars.pop();
      s = chars.join('') + '…';
    }
    // Some device fonts round fractional sizes. Keep a final width bound
    // even there, without dropping the last digit.
    const width = ctx.measureText(s).width;
    if (width > max) {
      ctx.save(); ctx.translate(x, y); ctx.scale(max / width, 1);
      ctx.fillText(s, 0, 0); ctx.restore();
      return max;
    }
    ctx.fillText(s,x,y);
    return width;
  };
  const line = (x,y,w,color) => { ctx.fillStyle=color;ctx.fillRect(x,y,w,2); };
  const portrait = (x,y,r) => {
    ctx.save();ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.clip();
    if (avatarImage) ctx.drawImage(avatarImage,x-r,y-r,r*2,r*2);
    else {
      ctx.fillStyle=paper;ctx.fillRect(x-r,y-r,2*r,2*r);
      text([...name][0],x,y+.35*r,r,ink,600,r*1.8,'center');
    }
    ctx.restore();
  };
  ctx.fillStyle=paper;ctx.fillRect(0,0,WIDTH,h);
  const sceneY=cover?320:431, sceneHeight=cover?349:708, footer=sceneY+sceneHeight;
  drawLandscape(ctx,id,seedFor(v),sceneY,sceneHeight);
  ctx.fillStyle=ground;ctx.fillRect(0,footer-1,WIDTH,h-footer+1);
  if (rail) {
    // The edge and the perforation belong to the ticket, not the QR artwork.
    ctx.strokeStyle=ink;ctx.lineWidth=4;ctx.strokeRect(24,24,952,h-48);
    for(let x=22;x<1000;x+=23) line(x,footer,12,paper);
    for(const x of [0,1000]) {
      ctx.beginPath();ctx.arc(x,footer,25,0,Math.PI*2);ctx.fillStyle='#FFFFFF';ctx.fill();
    }
  }
  const left=64;
  // The same server-issued summary is used for all three editions.
  text(String(v.year),left,cover?92:120,cover?68:94,ink,700);
  text('年度 Token 回顾',cover?266:332,cover?86:109,cover?36:40,ink,600);
  text('Token 群排名',936,cover?84:106,31,ink,500,243,'right');
  line(left,cover?118:154,872,id==='night'?'#486077':rail?'#BA7D42':'#CFC7A7');
  const y=cover?251:343;
  const unitSize = cover ? 66 : 79;
  const unitWidth = v.amount.unit.length * (unitSize + 5);
  const numberWidth = text(v.amount.value, left-6, y, cover ? 139 : 178, ink, 700, 860 - unitWidth);
  if (unitWidth) text(v.amount.unit, left+numberWidth+12, y-6, unitSize, accent, 700, unitWidth);
  text(v.exact+' tokens · 含缓存',left,y+(cover?52:69),cover?34:36,ink,500,cover?700:868);
  if (cover) {
    if (!v.to.endsWith('-12-31')) text('截至 ' + v.to.slice(5).replace('-', '.'),936,303,30,ink,500,160,'right');
    portrait(100,723,36);
    text(name,158,737,39,'#FFF9E6',600,333,'left',true);
    text('活跃 '+v.summary.active_days+' 天',520,733,32,'#FFF9E6',500,187);
    drawCodeBadge(ctx,codeImage,741,568,194);
  } else {
    portrait(104,footer+84,40);
    text(name,170,footer+98,42,'#FFF9E6',600,502,'left',true);
    text('活跃 '+v.summary.active_days+' 天  ·  '+v.requestsText+' 次调用',left,footer+167,37,'#FFF9E6',500,627);
    text(v.range+'  ·  已同步 '+v.reported_days+' 天',left,footer+220,30,'#E3E4C9',500,632);
    drawCodeBadge(ctx,codeImage,724,footer+26,212);
  }
}

module.exports = { drawAnnualPoster, seedFor, WIDTH, HEIGHT, COVER_HEIGHT };
