const { drawLandscape } = require('./annual-art');
const { drawAnnualPoster, seedFor, WIDTH, HEIGHT, COVER_HEIGHT } = require('./annual-poster');
const { loadCodeImage } = require('../../../utils/share-code');

function canvasFor(wx, page) {
  return new Promise((resolve, reject) => {
    wx.createSelectorQuery().in(page).select('#annualCanvas').fields({ node: true }).exec(res => {
      const canvas = res?.[0]?.node;
      if (canvas) resolve(canvas);
      else reject(new Error('暂时无法绘图'));
    });
  });
}

function paint(wx, page, canvas, w, h, draw) {
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d'));
  return new Promise((resolve, reject) => wx.canvasToTempFilePath({
    canvas, width: w, height: h, destWidth: w, destHeight: h, fileType: 'png',
    success: r => resolve(r.tempFilePath), fail: reject,
  }, page));
}

async function portrait(canvas, url) {
  if (!url) return null;
  const { loadAvatarImage } = require('../../../utils/share-avatar');
  let timer;
  try {
    return await Promise.race([
      loadAvatarImage(canvas, url),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1200); }),
    ]);
  } finally { clearTimeout(timer); }
}

// Serialize exports on one offscreen canvas. Obsolete theme/year jobs never
// replace a newer preview or share cover, even if canvas export finishes late.
function annualImages(wx, api) {
  return {
    renderImages() {
      if (!this._ready || !this._socialVisible || this.data.loading || this.data.error) return;
      const { record, theme, v, slides } = this.data;
      const themes = slides.map(s => s.theme).filter(t => t && !this.data.art[t]);
      if (!record && (!v?.hasData || !themes.length)) return;
      const version = this._socialVersion;
      const active = () => version === this._socialVersion && this._socialVisible && this._epoch === api.accountEpoch();
      if (record) {
        if (this._exports?.id !== record.id) this._exports = { id: record.id };
        const cached = this._exports[theme];
        if (cached) { this.setData(cached); return; }
        this.setData({ imageError: '' });
      }
      const render = async () => {
        if (!active()) return;
        let canvas;
        try {
          canvas = await canvasFor(wx, this);
          if (!active()) return;
          if (!record) {
            for (const id of themes) {
              const path = await paint(wx, this, canvas, 800, 608, ctx => {
                ctx.scale(.8, .8);
                drawLandscape(ctx, id, seedFor(v));
              });
              if (!active()) return;
              this.setData({ art: { ...this.data.art, [id]: path } });
            }
            return;
          }
          const [codeImage, avatarImage] = await Promise.all([
            loadCodeImage(canvas), portrait(canvas, record.user.avatar_url),
          ]);
          if (!active()) return;
          const exportCard = cover => paint(wx, this, canvas, WIDTH, cover ? COVER_HEIGHT : HEIGHT, ctx =>
            drawAnnualPoster(ctx, { record, theme, codeImage, avatarImage, cover }));
          const socialCoverPath = await exportCard(true);
          if (!active()) return;
          this.setData({ socialCoverPath });
          const socialPosterPath = await exportCard(false);
          if (!active()) return;
          const images = { socialCoverPath, socialPosterPath, imageError: '' };
          this._exports[theme] = images;
          this.setData(images);
        } catch {
          // Story text and native sharing remain usable if canvas is unavailable.
          if (active() && record) this.setData({ imageError: '年卡图片未能生成' });
        } finally {
          if (canvas) { canvas.width = 1; canvas.height = 1; }
        }
      };
      this._drawing = (this._drawing || Promise.resolve()).then(render);
      return this._drawing;
    },
  };
}

module.exports = { annualImages };
