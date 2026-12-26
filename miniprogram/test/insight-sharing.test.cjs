const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {SOCIAL_HEIGHT}=require('../utils/social-poster');
const {drawInsightPoster,insightImages}=require('../utils/insight-poster');
const {drawMilestonePoster}=require('../utils/milestone-poster');
function context(){const texts=[],images=[],ctx=new Proxy({measureText:v=>({width:[...String(v)].length*16}),fillText:v=>texts.push(String(v)),drawImage:(...v)=>images.push(v)}, {get:(o,k)=>k in o?o[k]:()=>{}});return {ctx,texts,images};}
test('日历海报只用真实同步日，区分零、未同步与未来，保留作者和固定小程序码',()=>{
 const c=context(),code={official:true},report={month:'2026-10',summary:{tokens:258000000,reported_days:2,active_days:1},daily:[{day:'2026-10-01',reported:true,tokens:258000000},{day:'2026-10-02',reported:true,tokens:0},{day:'2026-10-03',reported:false,tokens:null},{day:'2026-10-04',future:true}]};
 assert.throws(()=>drawInsightPoster(c.ctx,{kind:'calendar',report}),/小程序码/);
 drawInsightPoster(c.ctx,{kind:'calendar',report,nickname:'原作者',codeImage:code});assert.ok(c.texts.includes('原作者'));assert.ok(c.texts.includes('2.58 亿 Tokens'));assert.ok(c.texts.includes('零用量'));assert.ok(c.texts.includes('未同步'));assert.ok(!c.texts.includes('01'));assert.equal(c.images.filter(r=>r[0]===code).length,1);
});
test('模型分析与趋势图保留正确口径、区间、截取范围，不虚构上期增长',()=>{
 for(const kind of ['analysis','trends']){const c=context(),row={name:'真实模型',tokens:258000000,users:2,rank:1,percent:83.2,previous_rank:null};
 const report={scope:'public',tool:'真实工具',from:'2026-10-01',to:'2026-10-07',previous_from:'2026-09-24',previous_to:'2026-09-30',summary:{users:3},items:[row],entries:[row]};
 drawInsightPoster(c.ctx,{kind,dimension:'models',metric:'users',report,codeImage:{official:true}});assert.ok(c.texts.some(v=>v.includes('模型')));assert.ok(c.texts.some(v=>v.includes('前 1 项')));
 assert.ok(c.texts.includes(kind==='trends'?'2 人':'2.58 亿'));if(kind==='trends'){assert.ok(c.texts.includes('上期无记录'));assert.ok(c.texts.some(v=>v.includes('2026-09-24')));}
 }
});
test('成就海报两个尺寸均绘制真实奖章与码图；完整数字上亿统一格式',()=>{
 for(const cover of [true,false]){const c=context(),code={official:true},art={art:true},usage={milestone:{art:'usage-orbit',family:'total',label:'累计用量',unit:'Tokens',threshold:1e8,current:258000000,earned:true,achieved_day:'2026-10-01',metric_label:'累计含缓存总量'}};
 assert.throws(()=>drawMilestonePoster(c.ctx,{user:{nickname:'作者'},usage,cover,codeImage:code}),/奖章/);
 drawMilestonePoster(c.ctx,{user:{nickname:'作者'},usage,cover,codeImage:code,badgeImage:art});assert.ok(c.texts.some(v=>v.includes('2.58 亿')));const pin=c.images.find(r=>r[0]===art);assert.equal(pin[3],pin[4]);const qr=c.images.find(r=>r[0]===code);assert.ok(qr[2]+qr[4]<=(cover?800:SOCIAL_HEIGHT));
 }
});
function fixture(){let epoch=0,exports=0,previews=0,codeLoad;const canvas={createImage:()=>{const img={};Object.defineProperty(img,'src',{set(){codeLoad=()=>img.onload();}});return img;},getContext:()=>context().ctx};
 const wx={createSelectorQuery:()=>({in(){return this;},select(){return this;},fields(){return this;},exec(fn){fn([{node:canvas}]);}}),canvasToTempFilePath:o=>{exports++;o.success({tempFilePath:'real-render.png'});},previewImage:()=>previews++,showToast(){}};
 const api={accountEpoch:()=>epoch,accountState:()=>''};const report={month:'2026-10',summary:{tokens:0,reported_days:0,active_days:0},daily:[]};
 const p={...insightImages(wx,api),_visible:true,data:{report},setData(v){Object.assign(this.data,v);},insightImageOptions:()=>({kind:'calendar'})};return{p,report,wx,api,loadCode:()=>codeLoad(),remove:()=>epoch++,get exports(){return exports;},get previews(){return previews;}};
}
test('图片按已显示报告复用；离页、换数据或注销时不导出不弹过期预览',async()=>{
 const f=fixture();const first=f.p.shareInsightImage();await new Promise(r=>setImmediate(r));f.loadCode();await first;await f.p.shareInsightImage();assert.equal(f.exports,1);assert.equal(f.previews,2);
 for(const interrupt of [f=>f.p._visible=false,f=>f.p.data.report={},f=>f.remove()]){const g=fixture(),pending=g.p.shareInsightImage();interrupt(g);await new Promise(r=>setImmediate(r));g.loadCode();await pending;assert.equal(g.exports,0);assert.equal(g.previews,0);assert.equal(g.p.data.insightImageBusy,false);}
});
test('取消显示费用立即废弃旧图片；绘制途中修改选择不会弹出旧金额的图片',async()=>{
 const f=fixture();f.p.data.display={cost:true};f.p.insightImageOptions=function(){return{kind:'calendar',display:this.data.display};};
 const first=f.p.shareInsightImage();await new Promise(r=>setImmediate(r));f.loadCode();await first;assert.equal(f.exports,1);
 f.p.data.display={cost:false};const second=f.p.shareInsightImage();await new Promise(r=>setImmediate(r));f.loadCode();await second;assert.equal(f.exports,2);
 const g=fixture();g.p.data.display={cost:true};g.p.insightImageOptions=f.p.insightImageOptions;
 const pending=g.p.shareInsightImage();await new Promise(r=>setImmediate(r));g.p.data.display={cost:false};g.loadCode();await pending;assert.equal(g.exports,0);assert.equal(g.previews,0);
});
function sharePage(name, wx = {}, api = {}) {
 let def;
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,`../pages/${name}/${name}.js`),'utf8'),{
  Page:value=>{def=value;},wx,require:id=>id.endsWith('/api')?api:require(path.join(__dirname,'../utils',path.basename(id)))
 });
 return {...def,data:{...def.data},setData(update){Object.assign(this.data,update);}};
}
test('私有分析和日历转发只介绍小程序，不带私人筛选条件', () => {
 for (const name of ['calendar', 'analysis']) {
  const p = sharePage(name);
  p.setData({scope:'mine', tool:'私人工具', focusName:'私有模型', period:'week', dimension:'models'});
  const card = p.onShareAppMessage();
  assert.equal(card.path, '/pages/index/index');
  assert.equal(card.imageUrl, '/assets/share-cover.png');
  assert.doesNotMatch(JSON.stringify(card), /私有|私人/);
 }
});
test('公开分析转发还原视图与指标，只有占比图按常用人数导出；私有链接不带筛选',()=>{
 const wx={showShareMenu(){}},sender=sharePage('analysis',wx);
 sender.onLoad({scope:'public',period:'week',tool:'A & B',name:'M+1'});
 sender.switchMetric({currentTarget:{dataset:{key:'people'}}});
 for(const view of ['donut','trend','list']){
  sender.switchView({currentTarget:{dataset:{key:view}}});
  const recipient=sharePage('analysis',wx);
  recipient.onLoad(Object.fromEntries(new URLSearchParams(sender.onShareAppMessage().path.split('?')[1])));
  assert.equal(recipient.data.view,view);assert.equal(recipient.data.metric,'people');
  assert.equal(recipient.data.tool,'A & B');assert.equal(recipient.data.focusName,'M+1');
  assert.equal(recipient.insightImageOptions().metric,view==='donut'?'people':'tokens');
 }
 sender.onLoad({scope:'public',view:'invalid',metric:'users'});
 assert.equal(sender.data.view,'donut');assert.equal(sender.data.metric,'tokens');
 sender.onLoad({scope:'mine',view:'trend',metric:'people',tool:'A & B',name:'M+1'});
 assert.equal(sender.insightImageOptions().metric,'tokens');assert.equal(sender.onShareAppMessage().path,'/pages/index/index');
});
test('分析图片生成时离页再返回，同一报告不弹旧菜单；新分享可取消或降级预览',async()=>{
 const f=fixture(),menus=[],raw={scope:'public',items:[],daily:[],summary:{tokens:0,breakdown_tokens:0}};
 f.wx.showShareMenu=()=>{};f.wx.showShareImageMenu=options=>menus.push(options);
 const p=sharePage('analysis',f.wx,{...f.api,peekAnalysis:()=>raw,fmtRelTime:()=>''});
 p.onLoad({scope:'public'});await p.onShow();
 const report=p.data.report,first=p.shareInsightImage();await new Promise(r=>setImmediate(r));
 p.onHide();await p.onShow();assert.equal(p.data.report,report);
 f.loadCode();await first;assert.equal(menus.length,0);assert.equal(f.exports,0);assert.equal(p.data.insightImageBusy,false);
 const second=p.shareInsightImage();await new Promise(r=>setImmediate(r));f.loadCode();await second;
 menus[0].fail({errMsg:'showShareImageMenu:fail cancel'});assert.equal(f.previews,0);
 await p.shareInsightImage();menus[1].fail({errMsg:'showShareImageMenu:fail unavailable'});
 assert.equal(f.previews,1);assert.equal(f.exports,1);
});
