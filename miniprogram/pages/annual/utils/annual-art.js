// Three small, deterministic landscape prints. No network textures or user identifiers.
// Coordinates are in a 1000 × 760 view box, shared by the story and both exports.
const THEMES = [
  { id: 'dawn', name: '晴山', paper: '#FFF5DF', ink: '#103F39', accent: '#BF4823', ground: '#103F39' },
  { id: 'night', name: '夜航', paper: '#10253F', ink: '#FFF1C7', accent: '#F7BB78', ground: '#091D32' },
  { id: 'rail', name: '车票', paper: '#FFE2A3', ink: '#482C24', accent: '#A23821', ground: '#482C24' },
];
const themeFor = id => THEMES.find(t => t.id === id) || THEMES[0];

function brush(c, seed, aspect) {
  let state = seed >>> 0;
  function rand() { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; }
  function path(points, color, width = 0) {
    c.beginPath();
    points.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y));
    if (width) { c.lineWidth = width; c.strokeStyle = color; c.stroke(); }
    else { c.closePath(); c.fillStyle = color; c.fill(); }
  }
  function rect(x, y, w, h, color) { c.fillStyle = color; c.fillRect(x, y, w, h); }
  function disc(x, y, r, color) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fillStyle = color; c.fill(); }
  function wash(y, bottom, colors) {
    const g = c.createLinearGradient(0, y, 0, bottom);
    colors.forEach((v, i) => g.addColorStop(i / (colors.length - 1), v));
    rect(0, y, 1000, bottom - y, g);
  }
  function arc(x, y, r, from, to, color, w) {
    c.beginPath(); c.arc(x, y, r, from, to); c.strokeStyle = color; c.lineWidth = w; c.stroke();
  }
  function spark(x, y, r, color) {
    path([[x,y-r],[x+r*.17,y-r*.19],[x+r*.7,y],[x+r*.17,y+r*.19],[x,y+r],
      [x-r*.17,y+r*.19],[x-r*.7,y],[x-r*.17,y-r*.19]], color);
  }
  function fir(x, y, h, color) {
    rect(x - h*.019, y-h*.8, h*.038, h*.85, color);
    for (let i=0; i<5; i++) {
      const cy=y-h+i*h*.155, w=h*(.06+i*.026);
      path([[x,cy],[x-w,cy+h*.32],[x,cy+h*.27],[x+w,cy+h*.32]], color);
    }
  }
  // Broken ridgelines. Widely spaced control points define the silhouette.
  function ridge(heights, color, roughness, trees = 0) {
    const points=[];
    let drift=0;
    for (let x=0; x<1000; x+=5) {
      const t=x/1000*(heights.length-1), j=Math.floor(t);
      drift=drift*.74+(rand()-.5)*roughness;
      const y=heights[j]+(heights[j+1]-heights[j])*(t-j)+drift;
      points.push([x,y]);
      if (trees && rand()>.36) fir(x,y+6,trees*(.25+rand()),color);
    }
    points.push([1000,heights[heights.length-1]],[1000,770],[0,770]);
    path(points,color);
  }
  function upright(x, y, draw) {
    // Keep the moon, sun and sails round on the shorter, landscape WeChat cover.
    c.save(); c.translate(x,y); c.scale(aspect,1); c.translate(-x,-y); draw(); c.restore();
  }
  function moon(x, y, radius) {
    c.beginPath();
    c.arc(x,y,radius,-Math.PI/2,.1,true);
    c.bezierCurveTo(x+radius*.08,y+radius*.41,x-radius*.40,y-radius*.08,x,y-radius);
    c.fillStyle='#FFE3A5'; c.fill();
  }
  function lake(y, colors, cx, light) {
    wash(y,760,colors);
    for (let i=0;i<122;i++) {
      const x=rand()*1000,dy=rand()*(760-y);
      rect(x,y+dy,rand()*90+5,1+rand()*3,i%4?'rgba(255,250,218,.24)':'rgba(7,54,64,.18)');
    }
    for (let i=0;i<60;i++) {
      const t=rand(),w=rand()*98+6;
      rect(cx-w/2+(rand()-.5)*(85+t*146),y+5+t*(750-y),w,1+rand()*3,light);
    }
  }
  function boat(x,y,s,ink,sail) {
    c.save();c.translate(x,y);c.scale(s*aspect,s);
    path([[-47,0],[51,-3],[33,12],[-32,12]],ink);
    rect(-3,-100,3,102,ink);
    path([[3,-100],[45,-10],[3,-6]],sail);
    path([[-7,-76],[-8,-9],[-40,-7]],sail);
    path([[-1,-101],[27,-98],[-1,-90]],'#E86538');
    rect(-28,19,68,3,ink);rect(-16,27,30,2,ink);
    c.restore();
  }
  function birds(x,y,color) {
    for (const [dx,dy,s] of [[0,0,1],[-49,31,.69],[44,-26,.53]]) {
      c.save();c.translate(x+dx,y+dy);c.scale(s,s);
      c.beginPath();c.moveTo(-20,-9);c.quadraticCurveTo(-10,-9,0,2);c.quadraticCurveTo(6,-10,22,-14);
      c.quadraticCurveTo(6,-4,0,9);c.quadraticCurveTo(-7,-3,-20,-9);c.fillStyle=color;c.fill();c.restore();
    }
  }
  return { rand, path, rect, disc, wash, arc, spark, fir, ridge, lake, boat, birds, upright, moon };
}

function dawn(b) {
  const { rect, disc, wash, arc, ridge, lake, boat, fir, birds }=b;
  wash(0,490,['#FFF5DF','#FFEDC5','#FFD194']);
  b.upright(686,233,()=>{
    for (const r of [183,198,226]) arc(686,233,r,0,Math.PI*2,'rgba(221,128,46,.33)',1.6);
    disc(686,233,147,'#F79544'); disc(686,233,130,'#F67A39');
  });
  rect(468,236,215,5,'#FFDB9C');rect(538,247,108,3,'#FFE8B2');
  rect(738,189,168,6,'#FFDC9E');rect(787,177,155,3,'#FFDC9E');
  birds(346,161,'#29504A');
  ridge([306,342,276,308,217,312,372,314,305,238,192],'#EDB171',13);
  ridge([216,259,339,305,369,329,393,376,310,301,244],'#ABB68A',15);
  ridge([135,194,270,288,369,351,414,449,418,347,348],'#68A58A',16);
  ridge([264,320,336,396,411,450,467,426,416,360,293],'#39877A',10,19);
  ridge([324,361,430,451,466,488,498,470,451,399,365],'#176560',8,26);
  lake(506,['#FFDB8A','#85C4A4','#448D80'],686,'#FFF2BC');
  boat(623,617,.85,'#123D38','#FFFBDA');
  ridge([471,530,609,684,744,774,777,743,679,634,566],'#255C50',7,18);
  ridge([530,587,662,711,764,803,790,769,726,695,643],'#103F39',8,32);
  for (const [x,y,h] of [[6,546,241],[58,586,209],[116,616,121],[190,673,107],[923,705,134],[968,687,226]]) fir(x,y,h,'#103F39');
}

function night(b) {
  const {rand,rect,disc,wash,arc,spark,ridge,lake,boat,fir}=b;
  wash(0,550,['#10253F','#21496C','#60849A','#F3BA87']);
  for(let i=0;i<115;i++) disc(rand()*1000,28+rand()*354,rand()*2.3+.45,'#FFF3D1');
  for (const r of [615,647,697,762]) arc(425,791,r,3.78,5.67,'rgba(250,217,152,.36)',1.35);
  b.upright(291,219,()=>b.moon(291,219,108));
  for (const [x,y,r] of [[95,259,13],[557,196,19],[761,109,12],[852,254,23],[449,275,9],[233,68,10]]) spark(x,y,r,'#FFE0A0');
  b.path([[485,295],[797,100],[676,183]],'rgba(255,220,175,.55)');spark(485,295,13,'#FFF4D8');
  ridge([405,322,413,385,416,370,318,366,289,332,221],'#515F81',13);
  ridge([257,316,371,414,448,393,391,353,400,325,347],'#284962',10);
  ridge([348,422,452,495,458,483,441,410,389,400,355],'#15334B',8,16);
  lake(498,['#A8B1AB','#406D8B','#122D4C'],286,'#FFDA95');
  boat(397,628,1.02,'#0B243B','#FFDB94');
  ridge([538,634,713,750,780,764,728,643,615,541,478],'#0D2C43',8,25);
  ridge([631,686,734,770,801,786,767,725,671,620,571],'#091D32',8,32);
  for (const [x,y,h] of [[56,694,144],[750,724,132],[878,657,226],[945,619,140],[1001,594,303]]) fir(x,y,h,'#091D32');
  for(let i=0;i<11;i++)rect(762+rand()*243,566+rand()*125,3+rand()*2,4,'#F8AD54');
}

function rail(c,b) {
  const {rect,disc,wash,arc,ridge,fir,birds}=b;
  wash(0,580,['#FFE2A3','#FFC97B','#FA9058']);
  b.upright(304,248,()=>disc(304,248,163,'#EB6036'));
  for(let i=0;i<6;i++)rect(72,251+i*20,440,2+i*1.3,'#FFC57A');
  birds(726,162,'#6D392D');
  ridge([303,251,323,346,388,325,254,299,213,272,303],'#E78948',11);
  ridge([277,340,383,421,382,401,350,347,316,344,290],'#BF5132',14);
  ridge([385,430,456,497,511,450,417,448,402,400,354],'#963D2D',6,17);
  ridge([421,479,541,555,591,646,672,585,534,501,430],'#722E2A',5,27);
  // Viaduct with cut-out arches, lit windows and the locomotive's headlight.
  const ink='#482C24', cream='#FFE6A9';
  rect(0,396,1000,32,ink);rect(0,404,1000,4,'#E78948');
  for (let x=-80;x<1100;x+=166){
    rect(x-14,424,28,336,ink);
    c.beginPath();c.moveTo(x,424);c.lineTo(x,524);c.bezierCurveTo(x+15,411,x+150,411,x+166,524);
    c.lineTo(x+166,424);c.closePath();c.fillStyle=ink;c.fill();
    arc(x+83,521,77,Math.PI,Math.PI*2,'#BA613E',5);
  }
  for(let x=22;x<718;x+=180){
    rect(x,336,173,50,ink);rect(x+3,344,167,28,cream);rect(x+8,384,151,9,ink);
    for(let i=0;i<8;i++)rect(x+9+i*20,348,14,18,ink);
    rect(x,376,173,5,'#E95F36');
    rect(x+57,330,60,6,ink);
  }
  b.path([[732,385],[732,336],[783,336],[820,365],[831,385]],ink);
  b.path([[747,346],[784,346],[810,367],[747,367]],cream);
  rect(751,383,63,10,ink);disc(815,376,5,cream);
  for (const x of [151,627,934]) {
    rect(x,269,6,128,ink);rect(x-22,275,48,5,ink);
  }
  c.beginPath();c.moveTo(0,301);for(const [x,y] of [[151,279],[627,279],[934,279],[1090,279]]) {
    c.quadraticCurveTo(x-101,318,x,y);
  }c.strokeStyle=ink;c.lineWidth=2;c.stroke();
  ridge([489,584,672,756,792,773,742,679,612,582,468],ink,10,31);
  for (const [x,y,h] of [[55,590,172],[129,633,128],[870,637,123],[945,552,166]]) fir(x,y,h,ink);
}

function drawLandscape(ctx, id, seed, y=0, height=760) {
  ctx.save();ctx.translate(0,y);ctx.scale(1,height/760);
  ctx.beginPath();ctx.rect(0,0,1000,760);ctx.clip();
  const b=brush(ctx,seed,height/760);
  if(id==='night') night(b); else if(id==='rail') rail(ctx,b); else dawn(b);
  // Light ink flecks keep flat regions and the water reflections distinct at poster size.
  for(let i=0;i<1750;i++) b.rect(b.rand()*1000,b.rand()*760,1+b.rand()*3,1+b.rand()*2,i%2?'rgba(255,246,212,.13)':'rgba(21,31,25,.065)');
  ctx.restore();
}
module.exports={ THEMES, themeFor, drawLandscape };
