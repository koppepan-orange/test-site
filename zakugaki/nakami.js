"use strict";
/* 雑ガキ調和
   お題（文字＋雑ガキ）を投げると、受け入れ待ち中の誰かにランダムで届き、
   受け取った人は5分で描いて提出する。依頼者は高評価・コメント・保存ができる。
   データは Firebase Realtime Database の zakugakiChowa/ 以下だけを使う。
   完成後は雑ガキと待ち受け情報を消し、結果PNGと評価だけを残す。
   「保存して閉じる」で依頼ごと消え、手元には {お題}.png だけが残る。
   画像は requests/ には入れず images/{id}/ に分ける。requests/ は
   状態確認・待機列・掃除で何度も読まれるので、ここが重いと
   転送量で死ぬ（2026-12-28に1日で32.68GB）。旧形式の
   requests/{id}/sketch・result も読めるようにしてある。 */

let firebaseConfig = {
  apiKey: "AIzaSyBN5V_E6PzwlJn7IwVsluKIWNIyathhxj0",
  authDomain: "koppepan-orange.firebaseapp.com",
  databaseURL: "https://koppepan-orange-default-rtdb.firebaseio.com",
  projectId: "koppepan-orange",
  storageBucket: "koppepan-orange.appspot.com",
  messagingSenderId: "730150198097",
  appId: "1:730150198097:web:076a074a3d406053155170",
  measurementId: "G-MYKJWD203Z"
};

let SIZE_C = 1024;
let LIMIT_C = 5 * 60 * 1000;
let SENT_LIMIT_C = 3 * 60 * 1000;
let DRAW_GRACE_C = 60 * 1000;
let dbC = null;
let rootC = null;
let meC = "";
let offsetC = 0;
let waitingC = false;
let busyC = false;
let queueC = [];
let gaveUpC = {};
let statusIdC = "";
let statusRefC = null;
let drawC = null;
let drawRefC = null;
let allowC = { a: false, b: false };
let allRefC = null;
let timerIntC = null;
let pollIntC = null;
let pollTickC = 0;
let imgCacheC = {};
let histCacheC = {};
let audioC = null;

function $(id){
  return document.getElementById(id);
}
function nowF(){
  return Date.now() + offsetC;
}
function escF(s){
  if(s == null){ return ""; }
  return String(s);
}
function fetchImgF(id, kind, doneF){
  let key = id + "/" + kind;
  if(imgCacheC[key]){ doneF(imgCacheC[key]); return; }
  if(!rootC || !id){ doneF(null); return; }
  rootC.child("images/" + id + "/" + kind).once("value").then(function(snap){
    let v = snap.val();
    if(v){ imgCacheC[key] = v; }
    doneF(v);
  }).catch(function(){ doneF(null); });
}
function toastF(msg){
  let tD = $("toastD");
  tD.textContent = msg;
  tD.hidden = false;
  clearTimeout(toastF.tC);
  toastF.tC = setTimeout(function(){ tD.hidden = true; }, 3400);
}
function fmtTimeF(ms){
  if(ms < 0){ ms = 0; }
  let s = Math.ceil(ms / 1000);
  let m = Math.floor(s / 60);
  let r = s % 60;
  let pad = "";
  if(r < 10){ pad = "0"; }
  return m + ":" + pad + r;
}
function fmtWhenF(ts){
  let d = new Date(ts);
  let pad = "";
  if(d.getMinutes() < 10){ pad = "0"; }
  return (d.getMonth() + 1) + "/" + d.getDate() + " " + d.getHours() + ":" + pad + d.getMinutes();
}
function fileNameF(theme){
  let n = escF(theme).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim();
  if(n == ""){ n = "雑ガキ"; }
  if(n.length > 40){ n = n.slice(0, 40); }
  return n + ".png";
}
function beepF(notes){
  try{
    if(!audioC){
      let AC = window.AudioContext || window.webkitAudioContext;
      if(!AC){ return; }
      audioC = new AC();
    }
    if(audioC.state == "suspended"){ audioC.resume(); }
    let t = audioC.currentTime;
    for(let i = 0; i < notes.length; i++){
      let o = audioC.createOscillator();
      let g = audioC.createGain();
      o.type = "square";
      o.frequency.value = notes[i];
      g.gain.setValueAtTime(0.06, t + i * 0.13);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.13 + 0.12);
      o.connect(g);
      g.connect(audioC.destination);
      o.start(t + i * 0.13);
      o.stop(t + i * 0.13 + 0.13);
    }
  }catch(e){}
}
function showViewF(id){
  let views = ["homeViewD", "requestViewD", "statusViewD", "drawViewD", "allViewD"];
  for(let i = 0; i < views.length; i++){
    $(views[i]).hidden = views[i] != id;
  }
  window.scrollTo(0, 0);
}

/* ================= エディタ =================
   一筆書きの中では濃くならない作り:
   ペン・まぶしはプレビュー層に不透明で描き、離した瞬間に
   設定した薄さで一度だけ本キャンバスへ重ねる。
   消しゴムは筆跡のマスクを重ねて一度だけ消す。
   塗りつぶしは訪問済みマスクで二度塗りしない。
   だから重ね塗りの濃化は「次のひと筆」から起きる。 */
function makeEditorF(boxD){
  let edC = {
    tool: "pen",
    color: "#23272f",
    size: { pen: 9, spray: 70, eraser: 44 },
    alpha: { pen: 1, spray: 0.55, eraser: 1, fill: 1 },
    tol: 20,
    dens: 45,
    str: 0.8,
    undo: [],
    redo: [],
    drawing: false,
    last: null,
    snap: null,
    sprayInt: null
  };
  let colorsC = ["#23272f", "#ffffff", "#d64541", "#e8843c", "#e8c547", "#58a05c", "#3d8fa8", "#3556a8", "#7a4fa3", "#e58bb1", "#8a5a3b", "#9aa0aa"];
  let toolsC = [
    ["pen", "ペン"],
    ["fill", "塗りつぶし"],
    ["spray", "まぶし"],
    ["eraser", "消しゴム"],
    ["spoit", "スポイト"]
  ];
  let html = "";
  html += '<div class="editorD">';
  html += '<div class="toolRowD">';
  for(let i = 0; i < toolsC.length; i++){
    html += '<button type="button" class="toolBtnD" data-tool="' + toolsC[i][0] + '">' + toolsC[i][1] + "</button>";
  }
  html += '<span style="flex:1"></span>';
  html += '<button type="button" class="miniBtnD" data-act="undo">↩ 戻す</button>';
  html += '<button type="button" class="miniBtnD" data-act="redo">↪ 進む</button>';
  html += '<button type="button" class="miniBtnD" data-act="clear">全消し</button>';
  html += "</div>";
  html += '<div class="colorRowD">';
  for(let i = 0; i < colorsC.length; i++){
    html += '<button type="button" class="swatchD" data-color="' + colorsC[i] + '" style="background:' + colorsC[i] + '" aria-label="色"></button>';
  }
  html += '<input type="color" class="colorPickD" value="#23272f" aria-label="色を選ぶ">';
  html += "</div>";
  html += '<div class="sliderRowD">';
  html += '<label class="sliderD" data-row="size">太さ<span class="sliderValD" data-val="size"></span><input type="range" data-sl="size" min="1" max="200" step="1"></label>';
  html += '<label class="sliderD" data-row="alpha">薄さ（透明度）<span class="sliderValD" data-val="alpha"></span><input type="range" data-sl="alpha" min="5" max="100" step="1"></label>';
  html += '<label class="sliderD" data-row="tol" hidden>隙間の許容率<span class="sliderValD" data-val="tol"></span><input type="range" data-sl="tol" min="0" max="100" step="1"></label>';
  html += '<label class="sliderD" data-row="dens" hidden>密度<span class="sliderValD" data-val="dens"></span><input type="range" data-sl="dens" min="5" max="140" step="1"></label>';
  html += '<label class="sliderD" data-row="str" hidden>消しゴムの強さ<span class="sliderValD" data-val="str"></span><input type="range" data-sl="str" min="5" max="100" step="1"></label>';
  html += "</div>";
  html += '<div class="canvasWrapD">';
  html += '<img class="overlayImgD" alt="" hidden>';
  html += '<canvas class="baseCanvasD" width="' + SIZE_C + '" height="' + SIZE_C + '"></canvas>';
  html += '<canvas class="prevCanvasD" width="' + SIZE_C + '" height="' + SIZE_C + '"></canvas>';
  html += "</div></div>";
  boxD.innerHTML = html;

  let baseD = boxD.querySelector(".baseCanvasD");
  let prevD = boxD.querySelector(".prevCanvasD");
  let overD = boxD.querySelector(".overlayImgD");
  let bX = baseD.getContext("2d", { willReadFrequently: true });
  let pX = prevD.getContext("2d");
  edC.baseD = baseD;
  edC.overD = overD;

  function qF(sel){ return boxD.querySelector(sel); }
  function qaF(sel){ return boxD.querySelectorAll(sel); }

  function pushUndoF(){
    let c = document.createElement("canvas");
    c.width = SIZE_C;
    c.height = SIZE_C;
    c.getContext("2d").drawImage(baseD, 0, 0);
    edC.undo.push(c);
    if(edC.undo.length > 12){ edC.undo.shift(); }
    edC.redo = [];
    syncBtnsF();
  }
  function restoreF(c){
    bX.save();
    bX.globalCompositeOperation = "copy";
    bX.globalAlpha = 1;
    bX.drawImage(c, 0, 0);
    bX.restore();
  }
  function snapshotF(){
    let c = document.createElement("canvas");
    c.width = SIZE_C;
    c.height = SIZE_C;
    c.getContext("2d").drawImage(baseD, 0, 0);
    return c;
  }
  function syncBtnsF(){
    qF('[data-act="undo"]').disabled = edC.undo.length == 0;
    qF('[data-act="redo"]').disabled = edC.redo.length == 0;
  }
  edC.onChangeC = null;
  function notifyF(){
    if(edC.onChangeC){ edC.onChangeC(); }
  }
  edC.rawF = function(maxSize){
    let out = maxSize || SIZE_C;
    if(out == SIZE_C){ return baseD.toDataURL("image/png"); }
    let c = document.createElement("canvas");
    c.width = out;
    c.height = out;
    c.getContext("2d").drawImage(baseD, 0, 0, out, out);
    return c.toDataURL("image/png");
  };
  edC.loadF = function(src, doneF){
    let img = new Image();
    img.onload = function(){
      bX.clearRect(0, 0, SIZE_C, SIZE_C);
      bX.drawImage(img, 0, 0, SIZE_C, SIZE_C);
      if(doneF){ doneF(true); }
    };
    img.onerror = function(){
      if(doneF){ doneF(false); }
    };
    img.src = src;
  };
  edC.undoF = function(){
    if(edC.undo.length == 0){ return; }
    edC.redo.push(snapshotF());
    restoreF(edC.undo.pop());
    syncBtnsF();
    notifyF();
  };
  edC.redoF = function(){
    if(edC.redo.length == 0){ return; }
    edC.undo.push(snapshotF());
    restoreF(edC.redo.pop());
    syncBtnsF();
    notifyF();
  };
  edC.clearF = function(){
    if(edC.isBlankF()){ return; }
    pushUndoF();
    bX.clearRect(0, 0, SIZE_C, SIZE_C);
    notifyF();
  };
  edC.resetF = function(){
    bX.clearRect(0, 0, SIZE_C, SIZE_C);
    pX.clearRect(0, 0, SIZE_C, SIZE_C);
    edC.undo = [];
    edC.redo = [];
    overD.hidden = true;
    overD.removeAttribute("src");
    syncBtnsF();
  };
  edC.isBlankF = function(){
    let d = bX.getImageData(0, 0, SIZE_C, SIZE_C).data;
    for(let i = 3; i < d.length; i += 16){
      if(d[i] > 0){ return false; }
    }
    return true;
  };
  edC.exportF = function(maxSize){
    let out = maxSize || SIZE_C;
    let c = document.createElement("canvas");
    c.width = out;
    c.height = out;
    let x = c.getContext("2d");
    x.fillStyle = "#ffffff";
    x.fillRect(0, 0, out, out);
    x.drawImage(baseD, 0, 0, out, out);
    return c.toDataURL("image/png");
  };
  edC.setOverlayF = function(src, show){
    if(src){
      overD.src = src;
      overD.hidden = !show;
    }
    else{
      overD.hidden = true;
      overD.removeAttribute("src");
    }
  };

  function syncToolF(){
    let btns = qaF(".toolBtnD");
    for(let i = 0; i < btns.length; i++){
      btns[i].classList.toggle("selC", btns[i].getAttribute("data-tool") == edC.tool);
    }
    let sws = qaF(".swatchD");
    for(let i = 0; i < sws.length; i++){
      sws[i].classList.toggle("selC", sws[i].getAttribute("data-color") == edC.color);
    }
    qF(".colorPickD").value = edC.color;
    let hasSize = edC.tool == "pen" || edC.tool == "spray" || edC.tool == "eraser";
    qF('[data-row="size"]').hidden = !hasSize;
    qF('[data-row="alpha"]').hidden = edC.tool == "spoit";
    qF('[data-row="tol"]').hidden = edC.tool != "fill";
    qF('[data-row="dens"]').hidden = edC.tool != "spray";
    qF('[data-row="str"]').hidden = edC.tool != "eraser";
    if(hasSize){
      let sl = qF('[data-sl="size"]');
      if(edC.tool == "pen"){ sl.min = 1; sl.max = 70; }
      else if(edC.tool == "spray"){ sl.min = 12; sl.max = 240; }
      else{ sl.min = 4; sl.max = 240; }
      sl.value = edC.size[edC.tool];
      qF('[data-val="size"]').textContent = edC.size[edC.tool];
    }
    if(edC.alpha[edC.tool] != null){
      qF('[data-sl="alpha"]').value = Math.round(edC.alpha[edC.tool] * 100);
      qF('[data-val="alpha"]').textContent = Math.round(edC.alpha[edC.tool] * 100) + "%";
    }
    qF('[data-sl="tol"]').value = edC.tol;
    qF('[data-val="tol"]').textContent = edC.tol;
    qF('[data-sl="dens"]').value = edC.dens;
    qF('[data-val="dens"]').textContent = edC.dens;
    qF('[data-sl="str"]').value = Math.round(edC.str * 100);
    qF('[data-val="str"]').textContent = Math.round(edC.str * 100) + "%";
  }
  edC.syncF = syncToolF;

  let btns = qaF(".toolBtnD");
  for(let i = 0; i < btns.length; i++){
    btns[i].addEventListener("click", function(){
      edC.tool = this.getAttribute("data-tool");
      syncToolF();
    });
  }
  let sws = qaF(".swatchD");
  for(let i = 0; i < sws.length; i++){
    sws[i].addEventListener("click", function(){
      edC.color = this.getAttribute("data-color");
      if(edC.tool == "eraser" || edC.tool == "spoit"){ edC.tool = "pen"; }
      syncToolF();
    });
  }
  qF(".colorPickD").addEventListener("input", function(){
    edC.color = this.value;
    if(edC.tool == "eraser" || edC.tool == "spoit"){ edC.tool = "pen"; }
    syncToolF();
  });
  let sliders = qaF("input[data-sl]");
  for(let i = 0; i < sliders.length; i++){
    sliders[i].addEventListener("input", function(){
      let k = this.getAttribute("data-sl");
      let v = Number(this.value);
      if(k == "size"){ edC.size[edC.tool] = v; }
      else if(k == "alpha"){ edC.alpha[edC.tool] = v / 100; }
      else if(k == "tol"){ edC.tol = v; }
      else if(k == "dens"){ edC.dens = v; }
      else if(k == "str"){ edC.str = v / 100; }
      syncToolF();
    });
  }
  qF('[data-act="undo"]').addEventListener("click", function(){ edC.undoF(); });
  qF('[data-act="redo"]').addEventListener("click", function(){ edC.redoF(); });
  qF('[data-act="clear"]').addEventListener("click", function(){ edC.clearF(); });

  function posF(e){
    let r = prevD.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width * SIZE_C,
      y: (e.clientY - r.top) / r.height * SIZE_C
    };
  }
  function hexRgbF(hex){
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16)
    ];
  }
  function fillF(px, py){
    let img = bX.getImageData(0, 0, SIZE_C, SIZE_C);
    let d = img.data;
    let sx = Math.max(0, Math.min(SIZE_C - 1, Math.floor(px)));
    let sy = Math.max(0, Math.min(SIZE_C - 1, Math.floor(py)));
    let si = (sy * SIZE_C + sx) * 4;
    let tr = d[si], tg = d[si + 1], tb = d[si + 2], ta = d[si + 3];
    let rgb = hexRgbF(edC.color);
    let a = edC.alpha.fill;
    let thr = edC.tol / 100 * 441;
    let seen = new Uint8Array(SIZE_C * SIZE_C);
    let stack = [sx, sy];
    seen[sy * SIZE_C + sx] = 1;
    while(stack.length > 0){
      let y = stack.pop();
      let x = stack.pop();
      let x0 = x;
      while(x0 > 0 && matchF(x0 - 1, y)){ x0--; }
      let up = false;
      let down = false;
      for(let cx = x0; cx < SIZE_C; cx++){
        if(!matchF(cx, y)){ break; }
        seen[y * SIZE_C + cx] = 1;
        blendF(cx, y);
        if(y > 0){
          if(matchF(cx, y - 1)){
            if(!up){ stack.push(cx, y - 1); up = true; }
          }
          else{ up = false; }
        }
        if(y < SIZE_C - 1){
          if(matchF(cx, y + 1)){
            if(!down){ stack.push(cx, y + 1); down = true; }
          }
          else{ down = false; }
        }
      }
    }
    bX.putImageData(img, 0, 0);
    function matchF(x, y){
      if(seen[y * SIZE_C + x]){ return false; }
      let i = (y * SIZE_C + x) * 4;
      let dr = d[i] - tr;
      let dg = d[i + 1] - tg;
      let db = d[i + 2] - tb;
      let da = d[i + 3] - ta;
      return Math.sqrt(dr * dr + dg * dg + db * db + da * da) <= thr;
    }
    function blendF(x, y){
      let i = (y * SIZE_C + x) * 4;
      let da = d[i + 3] / 255;
      let oa = a + da * (1 - a);
      if(oa <= 0){ return; }
      d[i] = (rgb[0] * a + d[i] * da * (1 - a)) / oa;
      d[i + 1] = (rgb[1] * a + d[i + 1] * da * (1 - a)) / oa;
      d[i + 2] = (rgb[2] * a + d[i + 2] * da * (1 - a)) / oa;
      d[i + 3] = oa * 255;
    }
  }
  function spoitF(px, py){
    let c = document.createElement("canvas");
    c.width = SIZE_C;
    c.height = SIZE_C;
    let x = c.getContext("2d", { willReadFrequently: true });
    x.fillStyle = "#ffffff";
    x.fillRect(0, 0, SIZE_C, SIZE_C);
    x.drawImage(baseD, 0, 0);
    let sx = Math.max(0, Math.min(SIZE_C - 1, Math.floor(px)));
    let sy = Math.max(0, Math.min(SIZE_C - 1, Math.floor(py)));
    let d = x.getImageData(sx, sy, 1, 1).data;
    let hex = "#";
    for(let i = 0; i < 3; i++){
      if(d[i] < 16){ hex += "0"; }
      hex += d[i].toString(16);
    }
    edC.color = hex;
    edC.tool = "pen";
    syncToolF();
  }
  function penLineF(a, b, width){
    pX.strokeStyle = edC.color;
    pX.lineWidth = width;
    pX.lineCap = "round";
    pX.lineJoin = "round";
    pX.beginPath();
    pX.moveTo(a.x, a.y);
    pX.lineTo(b.x, b.y);
    pX.stroke();
  }
  function sprayF(p){
    let R = edC.size.spray / 2;
    pX.fillStyle = edC.color;
    for(let i = 0; i < edC.dens; i++){
      let ang = Math.random() * Math.PI * 2;
      let r = R * Math.sqrt(Math.random());
      let x = p.x + Math.cos(ang) * r;
      let y = p.y + Math.sin(ang) * r;
      let dot = 0.8 + Math.random() * 1.9;
      pX.beginPath();
      pX.arc(x, y, dot, 0, Math.PI * 2);
      pX.fill();
    }
  }
  function eraseLineF(a, b){
    pX.strokeStyle = "#000000";
    pX.lineWidth = edC.size.eraser;
    pX.lineCap = "round";
    pX.lineJoin = "round";
    pX.beginPath();
    pX.moveTo(a.x, a.y);
    pX.lineTo(b.x, b.y);
    pX.stroke();
    restoreF(edC.snap);
    bX.save();
    bX.globalCompositeOperation = "destination-out";
    bX.globalAlpha = edC.str * edC.alpha.eraser;
    bX.drawImage(prevD, 0, 0);
    bX.restore();
  }
  function widthF(e){
    let w = edC.size.pen;
    if(e.pointerType == "pen" && e.pressure > 0){
      w = w * (0.35 + e.pressure * 1.1);
    }
    return Math.max(1, w);
  }

  prevD.addEventListener("pointerdown", function(e){
    e.preventDefault();
    prevD.setPointerCapture(e.pointerId);
    let p = posF(e);
    if(edC.tool == "fill"){
      pushUndoF();
      fillF(p.x, p.y);
      notifyF();
      return;
    }
    if(edC.tool == "spoit"){
      spoitF(p.x, p.y);
      return;
    }
    pushUndoF();
    edC.drawing = true;
    edC.last = p;
    pX.clearRect(0, 0, SIZE_C, SIZE_C);
    if(edC.tool == "pen"){
      prevD.style.opacity = edC.alpha.pen;
      penLineF(p, { x: p.x + 0.01, y: p.y + 0.01 }, widthF(e));
    }
    else if(edC.tool == "spray"){
      prevD.style.opacity = edC.alpha.spray;
      sprayF(p);
      edC.sprayInt = setInterval(function(){ sprayF(edC.last); }, 40);
    }
    else if(edC.tool == "eraser"){
      prevD.style.opacity = 0;
      edC.snap = snapshotF();
      eraseLineF(p, { x: p.x + 0.01, y: p.y + 0.01 });
    }
  });
  prevD.addEventListener("pointermove", function(e){
    if(!edC.drawing){ return; }
    e.preventDefault();
    let p = posF(e);
    if(edC.tool == "pen"){
      let dist = Math.hypot(p.x - edC.last.x, p.y - edC.last.y);
      let steps = Math.max(1, Math.floor(dist / 4));
      for(let i = 1; i <= steps; i++){
        let a = {
          x: edC.last.x + (p.x - edC.last.x) * (i - 1) / steps,
          y: edC.last.y + (p.y - edC.last.y) * (i - 1) / steps
        };
        let b = {
          x: edC.last.x + (p.x - edC.last.x) * i / steps,
          y: edC.last.y + (p.y - edC.last.y) * i / steps
        };
        penLineF(a, b, widthF(e));
      }
    }
    else if(edC.tool == "spray"){
      sprayF(p);
    }
    else if(edC.tool == "eraser"){
      eraseLineF(edC.last, p);
    }
    edC.last = p;
  });
  function endStrokeF(){
    if(!edC.drawing){ return; }
    edC.drawing = false;
    if(edC.sprayInt){
      clearInterval(edC.sprayInt);
      edC.sprayInt = null;
    }
    if(edC.tool == "pen" || edC.tool == "spray"){
      bX.save();
      bX.globalAlpha = edC.alpha[edC.tool];
      bX.drawImage(prevD, 0, 0);
      bX.restore();
    }
    pX.clearRect(0, 0, SIZE_C, SIZE_C);
    prevD.style.opacity = 1;
    edC.snap = null;
    notifyF();
  }
  prevD.addEventListener("pointerup", endStrokeF);
  prevD.addEventListener("pointercancel", endStrokeF);

  syncToolF();
  syncBtnsF();
  return edC;
}

/* ================= 記録（この端末だけ） ================= */
function histLoadF(){
  try{
    return JSON.parse(localStorage.getItem("zakugakiHist") || "[]");
  }catch(e){
    return [];
  }
}
function histAddF(id, role, theme){
  let h = histLoadF().filter(function(x){ return x.id != id; });
  h.unshift({ id: id, role: role, theme: theme, at: Date.now() });
  localStorage.setItem("zakugakiHist", JSON.stringify(h.slice(0, 30)));
  if(!$("homeViewD").hidden){ renderHistF(); }
}
function statusLabelF(r){
  if(!r){ return ["消えた", "deadC"]; }
  if(r.status == "waiting"){ return ["待機列", "waitC"]; }
  if(r.status == "sent"){ return ["届いた", "waitC"]; }
  if(r.status == "drawing"){ return ["描いてる", ""]; }
  if(r.status == "done"){ return ["完成", "doneC"]; }
  if(r.status == "expired"){ return ["時間切れ", "deadC"]; }
  if(r.status == "cancelled"){ return ["取消", "deadC"]; }
  return [r.status, ""];
}
function renderHistF(){
  let boxD = $("histD");
  let h = histLoadF();
  if(h.length == 0){
    boxD.innerHTML = '<p class="emptyD">まだ何もない。まず投げるか、待ち受けてみなさい。</p>';
    return;
  }
  boxD.innerHTML = "";
  h.forEach(function(item){
    let btnD = document.createElement("button");
    btnD.className = "histItemD";
    let imgHtml = "";
    btnD.innerHTML = imgHtml +
      '<span style="min-width:0"><span class="histThemeD"></span>' +
      '<span class="histMetaD" style="display:block"></span></span>' +
      '<span class="badgeD waitC">確認中</span>';
    btnD.querySelector(".histThemeD").textContent = item.theme || "雑ガキ";
    let roleText = "あなたが描く側";
    if(item.role == "from"){ roleText = "あなたのお願い"; }
    btnD.querySelector(".histMetaD").textContent = roleText + "・" + fmtWhenF(item.at);
    btnD.addEventListener("click", function(){
      openStatusF(item.id);
    });
    boxD.appendChild(btnD);
    let cached = histCacheC[item.id];
    if(cached && Date.now() - cached.at < 60000){
      let badgeD = btnD.querySelector(".badgeD");
      badgeD.textContent = cached.lab[0];
      badgeD.className = "badgeD " + cached.lab[1];
    }
    else if(rootC){
      rootC.child("requests/" + item.id + "/status").once("value").then(function(snap){
        let lab = statusLabelF(snap.val() ? { status: snap.val() } : null);
        histCacheC[item.id] = { lab: lab, at: Date.now() };
        let badgeD = btnD.querySelector(".badgeD");
        badgeD.textContent = lab[0];
        badgeD.className = "badgeD " + lab[1];
      }).catch(function(){});
    }
  });
}

/* ================= 結果・評価 ================= */
function renderResultF(boxD, id, r, localOnly, hideClose){
  let likes = 0;
  if(r.likes){ likes = Object.keys(r.likes).length; }
  let liked = r.likes && r.likes[meC];
  let html = "";
  if(r.result || r.hasResult || r.hasSketch){
    html += '<img class="resultImgD" alt="完成した絵">';
  }
  else{
    html += '<p class="emptyD">まだ絵はない。</p>';
  }
  html += '<div class="actRowD">';
  let likeText = "♡ 高評価";
  if(liked){ likeText = "♥ 高評価済み"; }
  html += '<button type="button" class="actBtnD likeC" data-act="like">' + likeText + " " + likes + "</button>";
  if(r.result || r.hasResult || r.hasSketch){
    html += '<a class="actBtnD saveC" data-act="save" download="">' + "画像を保存（" + fileNameF(r.theme) + "）</a>";
  }
  if(!localOnly && !hideClose && r.from == meC){
    html += '<button type="button" class="actBtnD dangerC" data-act="close">保存して依頼を閉じる（DBから消す）</button>';
  }
  html += "</div>";
  html += '<p class="noteD">スマホで保存できない時は、画像を長押しして保存してね。</p>';
  html += '<div class="commentBoxD"><h3>コメント</h3><div data-comments="1"></div>';
  if(!localOnly){
    html += '<form class="commentFormD"><input type="text" maxlength="200" placeholder="感想を一言"><button type="submit">送る</button></form>';
  }
  html += "</div>";
  boxD.innerHTML = html;
  let imgD = boxD.querySelector(".resultImgD");
  let saveD = boxD.querySelector('[data-act="save"]');
  if(saveD){ saveD.setAttribute("download", fileNameF(r.theme)); }
  let setImgF = function(src){
    if(!src){ return; }
    if(imgD){ imgD.src = src; }
    if(saveD){ saveD.href = src; }
  };
  if(r.result){ setImgF(r.result); }
  else if(id && r.hasResult){ fetchImgF(id, "result", setImgF); }
  else if(id && r.hasSketch){ fetchImgF(id, "sketch", setImgF); }

  let likeD = boxD.querySelector('[data-act="like"]');
  likeD.addEventListener("click", function(){
    if(localOnly){
      likeD.textContent = "♥ 高評価 1";
      return;
    }
    let ref = rootC.child("requests/" + id + "/likes/" + meC);
    if(liked){ ref.remove(); }
    else{
      ref.set(true);
      beepF([880, 1174]);
    }
  });
  let closeD = boxD.querySelector('[data-act="close"]');
  if(closeD){
    closeD.addEventListener("click", function(){
      if(closeD.getAttribute("data-armed") != "1"){
        closeD.setAttribute("data-armed", "1");
        closeD.textContent = "結果もコメントも消える。保存したなら、もう一度押す";
        setTimeout(function(){
          closeD.removeAttribute("data-armed");
          closeD.textContent = "保存して依頼を閉じる（DBから消す）";
        }, 5000);
        return;
      }
      let updates = {};
      updates["requests/" + id] = null;
      updates["images/" + id] = null;
      if(r.to){ updates["inbox/" + r.to + "/" + id] = null; }
      rootC.update(updates).then(function(){
        toastF("閉じた。手元に " + fileNameF(r.theme) + " だけが残る");
        showViewF("homeViewD");
        renderHistF();
      });
    });
  }
  let commentsD = boxD.querySelector("[data-comments]");
  let list = [];
  if(r.comments){
    Object.keys(r.comments).forEach(function(k){
      list.push(r.comments[k]);
    });
    list.sort(function(a, b){ return a.at - b.at; });
  }
  if(list.length == 0){
    commentsD.innerHTML = '<p class="emptyD">まだコメントはない。</p>';
  }
  else{
    commentsD.innerHTML = "";
    list.slice(-50).forEach(function(c){
      let divD = document.createElement("div");
      divD.className = "commentD";
      let whoD = document.createElement("span");
      whoD.className = "whoD";
      whoD.textContent = c.who || "匿名";
      let textD = document.createElement("span");
      textD.textContent = c.text;
      let whenD = document.createElement("span");
      whenD.className = "whenD";
      whenD.textContent = fmtWhenF(c.at);
      divD.appendChild(whoD);
      divD.appendChild(textD);
      divD.appendChild(whenD);
      commentsD.appendChild(divD);
    });
  }
  let formD = boxD.querySelector(".commentFormD");
  if(formD){
    formD.addEventListener("submit", function(e){
      e.preventDefault();
      let inputD = formD.querySelector("input");
      let text = inputD.value.trim();
      if(text == ""){ return; }
      let who = "匿名";
      if(r.from == meC){ who = "依頼者"; }
      else if(r.to == meC){ who = "描いた人"; }
      rootC.child("requests/" + id + "/comments").push({
        text: text,
        who: who,
        at: nowF()
      }).then(function(){
        inputD.value = "";
      }).catch(function(){
        toastF("コメントを送れなかった");
      });
    });
  }
}

/* ================= 依頼の状態画面 ================= */
function openStatusF(id){
  statusIdC = id;
  if(statusRefC){ statusRefC.off(); }
  showViewF("statusViewD");
  let bodyD = $("statusBodyD");
  bodyD.innerHTML = '<p class="statusLineD">読み込み中…</p>';
  if(!rootC){
    bodyD.innerHTML = '<p class="statusLineD">DBに接続できていない。</p>';
    return;
  }
  statusRefC = rootC.child("requests/" + id);
  statusRefC.on("value", function(snap){
    if(statusIdC != id){ return; }
    let r = snap.val();
    renderStatusF(id, r);
  }, function(){
    bodyD.innerHTML = '<p class="statusLineD">読み込めなかった。接続を確認してね。</p>';
  });
}
function renderStatusF(id, r){
  let bodyD = $("statusBodyD");
  if(!r){
    $("statusTitleD").textContent = "依頼の状態";
    bodyD.innerHTML = '<p class="statusLineD">この依頼は消えた。<span class="statusSubD" style="display:block">閉じられたか、取り消されたみたい。</span></p>';
    return;
  }
  $("statusTitleD").textContent = "お題「" + (r.theme || "雑ガキ") + "」";
  if(r.status == "done" && (r.result || r.hasResult)){
    let head = "提出済み。依頼者の反応がここに出る。";
    if(r.from == meC){ head = "届いた。誰かが5分で描いてくれた。"; }
    bodyD.innerHTML = '<p class="statusLineD">' + head + "</p><div data-result='1'></div>";
    renderResultF(bodyD.querySelector("[data-result]"), id, r, false);
    return;
  }
  let msg = "";
  let sub = "";
  if(r.status == "waiting"){
    msg = "待機列にいる。";
    sub = "受け入れ待ちをONにした人が現れたら、その人に届く。この画面を開いたままでも、閉じても大丈夫。記録からいつでも戻れる。";
  }
  else if(r.status == "sent"){
    msg = "誰かに届いた。";
    sub = "相手が開いた瞬間から5分が始まる。3分開かれなければ、待機列に戻って別の誰かに回る。";
  }
  else if(r.status == "drawing"){
    let left = 0;
    if(r.deadline){ left = r.deadline - nowF(); }
    msg = "今、描いてる。残り " + fmtTimeF(left) + "。";
    sub = "タイマーが鳴ったら自動で提出される。相手が消えたら、待機列に戻って別の誰かに回る。";
    if(left < -30000 && r.from == meC){
      expireF(id);
    }
  }
  else if(r.status == "expired"){
    msg = "時間切れで返ってこなかった。";
    sub = "もう一度、別の誰かに回せる。";
  }
  else if(r.status == "cancelled"){
    msg = "取り消し済み。";
    sub = "";
  }
  let html = '<p class="statusLineD">' + msg;
  if(sub){ html += '<span class="statusSubD" style="display:block">' + sub + "</span>"; }
  html += "</p>";
  if(r.sketch || r.hasSketch){
    html += '<img class="resultImgD" alt="お題の雑ガキ" style="max-width:360px">';
  }
  html += '<div class="actRowD">';
  if(r.from == meC && (r.status == "waiting" || r.status == "sent" || r.status == "expired")){
    if(r.status == "expired"){
      html += '<button type="button" class="actBtnD saveC" data-act="again">別の誰かに回す</button>';
    }
    html += '<button type="button" class="actBtnD dangerC" data-act="cancel">依頼を取り消す</button>';
  }
  if(r.from == meC && r.status == "drawing"){
    html += '<button type="button" class="actBtnD saveC" data-act="addmin">＋1分追加</button>';
  }
  if(r.to == meC && (r.status == "sent" || r.status == "drawing")){
    html += '<button type="button" class="actBtnD saveC" data-act="draw">描く画面へ</button>';
  }
  html += "</div>";
  bodyD.innerHTML = html;
  if(r.sketch){
    bodyD.querySelector(".resultImgD").src = r.sketch;
  }
  else if(r.hasSketch){
    let skD = bodyD.querySelector(".resultImgD");
    fetchImgF(id, "sketch", function(src){ if(src && skD){ skD.src = src; } });
  }
  let againD = bodyD.querySelector('[data-act="again"]');
  if(againD){
    againD.addEventListener("click", function(){ requeueF(id, r); });
  }
  let cancelD = bodyD.querySelector('[data-act="cancel"]');
  if(cancelD){
    cancelD.addEventListener("click", function(){
      if(cancelD.getAttribute("data-armed") != "1"){
        cancelD.setAttribute("data-armed", "1");
        cancelD.textContent = "本当に取り消す？ もう一度押す";
        setTimeout(function(){
          cancelD.removeAttribute("data-armed");
          cancelD.textContent = "依頼を取り消す";
        }, 5000);
        return;
      }
      let updates = {};
      updates["requests/" + id] = null;
      updates["images/" + id] = null;
      if(r.to){ updates["inbox/" + r.to + "/" + id] = null; }
      rootC.update(updates).then(function(){
        toastF("取り消した");
        showViewF("homeViewD");
        renderHistF();
      });
    });
  }
  let addBtnD = bodyD.querySelector('[data-act="addmin"]');
  if(addBtnD){
    addBtnD.addEventListener("click", function(){
      addBtnD.disabled = true;
      rootC.child("requests/" + id).once("value").then(function(snap){
        let cur = snap.val();
        if(!cur || cur.from != meC || cur.status != "drawing" || !cur.deadline){
          toastF("もう追加できないみたい");
          return null;
        }
        let base = cur.deadline;
        if(base < nowF()){ base = nowF(); }
        return rootC.child("requests/" + id + "/deadline").set(base + 60 * 1000);
      }).then(function(){
        toastF("1分追加した");
      }).catch(function(){
        toastF("追加できなかった");
      }).then(function(){
        addBtnD.disabled = false;
      });
    });
  }
  let drawBtnD = bodyD.querySelector('[data-act="draw"]');
  if(drawBtnD){
    drawBtnD.addEventListener("click", function(){ startDrawF(id, r); });
  }
}
function stuckF(r){
  if(!r){ return false; }
  if(r.status == "sent"){
    let at = r.sentAt || r.createdAt || 0;
    return at > 0 && nowF() - at > SENT_LIMIT_C;
  }
  if(r.status == "drawing" && r.deadline){
    return nowF() - r.deadline > DRAW_GRACE_C;
  }
  return false;
}
function returnToPoolF(id){
  rootC.child("requests/" + id).once("value").then(function(snap){
    let before = snap.val();
    if(!stuckF(before)){ return null; }
    let oldTo = before.to;
    return rootC.child("requests/" + id).transaction(function(cur){
      if(cur == null){
        return { status: "waiting", from: "__retry__", theme: "", createdAt: 0 };
      }
      if(cur.to != oldTo || !stuckF(cur)){ return; }
      cur.status = "waiting";
      cur.to = null;
      cur.deadline = null;
      cur.sentAt = null;
      return cur;
    }).then(function(res){
      if(res.committed && res.snapshot.val() && res.snapshot.val().from == "__retry__"){
        rootC.child("requests/" + id).remove();
        return;
      }
      if(res.committed && oldTo){
        rootC.child("inbox/" + oldTo + "/" + id).remove();
      }
      if(res.committed){ tryClaimPoolF(); }
    });
  }).catch(function(){});
}
function sweepStuckF(){
  if(!rootC){ return; }
  ["sent", "drawing"].forEach(function(st){
    rootC.child("requests").orderByChild("status").equalTo(st).limitToFirst(20)
      .once("value").then(function(snap){
        let all = snap.val() || {};
        Object.keys(all).forEach(function(id){
          if(stuckF(all[id])){ returnToPoolF(id); }
        });
      }).catch(function(){});
  });
}
function expireF(id){
  returnToPoolF(id);
}
function syncWaitingF(){
  if(!rootC || !waitingC){ return; }
  let ref = rootC.child("waiting/" + meC);
  ref.onDisconnect().remove();
  ref.set({
    at: firebase.database.ServerValue.TIMESTAMP,
    busy: busyC
  }).catch(function(){});
}
function pickWaiterF(exclude){
  return rootC.child("waiting").once("value").then(function(snap){
    let w = snap.val() || {};
    let cands = Object.keys(w).filter(function(k){
      if(k == meC || k == exclude){ return false; }
      if(w[k] && w[k].busy){ return false; }
      let at = w[k] && w[k].at;
      if(at && nowF() - at > 5 * 60 * 1000){ return false; }
      return true;
    });
    if(cands.length == 0){ return null; }
    let lastTo = "";
    try{ lastTo = localStorage.getItem("zakugakiLastTo") || ""; }catch(e){}
    if(cands.length > 1 && cands.indexOf(lastTo) >= 0){
      cands = cands.filter(function(k){ return k != lastTo; });
    }
    let picked = cands[Math.floor(Math.random() * cands.length)];
    try{ localStorage.setItem("zakugakiLastTo", picked); }catch(e){}
    return picked;
  });
}
function requeueF(id, r){
  pickWaiterF(r.to).then(function(to){
    let updates = {};
    updates["requests/" + id + "/status"] = "waiting";
    if(to){ updates["requests/" + id + "/status"] = "sent"; }
    updates["requests/" + id + "/to"] = to;
    updates["requests/" + id + "/sentAt"] = null;
    if(to){ updates["requests/" + id + "/sentAt"] = nowF(); }
    updates["requests/" + id + "/deadline"] = null;
    updates["requests/" + id + "/result"] = null;
    updates["requests/" + id + "/hasResult"] = null;
    updates["images/" + id + "/result"] = null;
    if(r.to){ updates["inbox/" + r.to + "/" + id] = null; }
    if(to){ updates["inbox/" + to + "/" + id] = true; }
    return rootC.update(updates);
  }).then(function(){
    delete imgCacheC[id + "/result"];
    toastF("回し直した");
  }).catch(function(){
    toastF("回し直せなかった");
  });
}

/* ================= お願いを送る ================= */
let reqEditorC = null;
let ansEditorC = null;
function sendRequestF(){
  let theme = $("themeInputD").value.trim();
  let blank = reqEditorC.isBlankF();
  if(theme == "" && blank){
    $("reqMsgD").textContent = "お題の文字か、雑ガキのどちらかは要る。両方なしはさすがに無理。";
    return;
  }
  if(theme == ""){ theme = "雑ガキ"; }
  if(!rootC){
    $("reqMsgD").textContent = "DBに接続できていない。「お試し」なら今すぐ描ける。";
    return;
  }
  let btnD = $("sendReqD");
  btnD.disabled = true;
  $("reqMsgD").textContent = "";
  let sketch = null;
  if(!blank){ sketch = reqEditorC.exportF(384); }
  pickWaiterF(null).then(function(to){
    let ref = rootC.child("requests").push();
    let id = ref.key;
    let data = {
      theme: theme,
      sketch: null,
      hasSketch: sketch ? true : null,
      from: meC,
      to: to,
      status: "waiting",
      createdAt: nowF(),
      sentAt: null,
      deadline: null,
      result: null
    };
    if(to){ data.status = "sent"; data.sentAt = nowF(); }
    let updates = {};
    updates["requests/" + id] = data;
    if(sketch){ updates["images/" + id + "/sketch"] = sketch; }
    if(to){ updates["inbox/" + to + "/" + id] = true; }
    return rootC.update(updates).then(function(){
      histAddF(id, "from", theme);
      btnD.disabled = false;
      clearReqDraftF();
      $("themeInputD").value = "";
      reqEditorC.resetF();
      if(to){ toastF("待ち受け中の誰かに届けた"); }
      else{ toastF("待機列に入れた。誰かが待ち受けたら届く"); }
      openStatusF(id);
    });
  }).catch(function(){
    btnD.disabled = false;
    $("reqMsgD").textContent = "送れなかった。接続を確認してもう一度。";
  });
}

/* ================= 下書き（この端末だけ） =================
   タブが消える・再読み込みされても、絵とお題と待ち受けが戻る。 */
let draftTimerC = null;
function draftKeyF(){
  if(drawC && drawC.id){ return "zakugakiDraft-" + drawC.id; }
  return "zakugakiDraft-test";
}
function saveDraftSoonF(){
  if(draftTimerC){ clearTimeout(draftTimerC); }
  draftTimerC = setTimeout(saveDraftF, 250);
}
function saveDraftF(){
  draftTimerC = null;
  try{
    let data = ansEditorC.rawF(SIZE_C);
    if(data.length > 1800000){ data = ansEditorC.rawF(768); }
    if(data.length > 1800000){ data = ansEditorC.rawF(512); }
    localStorage.setItem(draftKeyF(), data);
  }catch(e){}
}
function clearDraftF(id){
  try{
    if(id){ localStorage.removeItem("zakugakiDraft-" + id); }
    else{ localStorage.removeItem(draftKeyF()); }
  }catch(e){}
}
function saveReqDraftSoonF(){
  try{
    let data = reqEditorC.rawF(512);
    localStorage.setItem("zakugakiReqDraft", data);
    localStorage.setItem("zakugakiReqTheme", $("themeInputD").value);
  }catch(e){}
}
function clearReqDraftF(){
  try{
    localStorage.removeItem("zakugakiReqDraft");
    localStorage.removeItem("zakugakiReqTheme");
  }catch(e){}
}

/* ================= 受け取る・描く ================= */
function tryClaimPoolF(){
  if(!rootC || !waitingC || busyC){ return; }
  try{
    if(localStorage.getItem("zakugakiDrawId")){ return; }
  }catch(e){}
  rootC.child("requests").orderByChild("status").equalTo("waiting").limitToFirst(20)
    .once("value").then(function(snap){
      let all = snap.val() || {};
      let ids = Object.keys(all).filter(function(id){
        return all[id].from != meC && !gaveUpC[id];
      }).sort(function(a, b){
        return (all[a].createdAt || 0) - (all[b].createdAt || 0);
      });
      claimNextF(ids, 0);
    }).catch(function(){});
}
function claimNextF(ids, i){
  if(i >= ids.length || busyC || !waitingC){ return; }
  let id = ids[i];
  rootC.child("requests/" + id).transaction(function(cur){
    if(cur == null){
      return { status: "waiting", from: "__retry__", theme: "", createdAt: 0 };
    }
    if(cur.status == "waiting" && cur.from != meC){
      cur.status = "drawing";
      cur.to = meC;
      cur.deadline = nowF() + LIMIT_C;
      return cur;
    }
    return;
  }).then(function(res){
    if(res.committed && res.snapshot.val() && res.snapshot.val().from == "__retry__"){
      rootC.child("requests/" + id).remove();
      claimNextF(ids, i + 1);
      return;
    }
    if(res.committed){
      let r = res.snapshot.val();
      rootC.child("inbox/" + meC + "/" + id).set(true);
      histAddF(id, "to", r.theme);
      startDrawF(id, r);
    }
    else{
      claimNextF(ids, i + 1);
    }
  }).catch(function(){
    claimNextF(ids, i + 1);
  });
}
function onInboxF(snap){
  handleInboxF(snap.key);
}
function checkInboxF(){
  if(!rootC || !waitingC || busyC){ return; }
  rootC.child("inbox/" + meC).once("value").then(function(snap){
    let box = snap.val() || {};
    Object.keys(box).forEach(function(id){
      handleInboxF(id);
    });
  }).catch(function(){});
}
function handleInboxF(id){
  if(drawC && drawC.id == id){ return; }
  let savedId = "";
  try{ savedId = localStorage.getItem("zakugakiDrawId") || ""; }catch(e){}
  if(savedId && savedId != id && !busyC){
    if(queueC.indexOf(id) < 0){ queueC.push(id); }
    return;
  }
  if(queueC.indexOf(id) >= 0){ return; }
  rootC.child("requests/" + id).once("value").then(function(s){
    let r = s.val();
    if(!r || r.to != meC){
      try{
        if(localStorage.getItem("zakugakiDrawId") == id){
          localStorage.removeItem("zakugakiDrawId");
          clearDraftF(id);
        }
      }catch(e){}
      return;
    }
    if(r.status == "done"){
      histAddF(id, "to", r.theme);
      return;
    }
    if(r.status != "sent" && r.status != "drawing"){ return; }
    if(r.status == "drawing" && r.deadline && r.deadline < nowF() - 30000){
      return;
    }
    histAddF(id, "to", r.theme);
    if(busyC){
      queueC.push(id);
      toastF("次のお題が届いてる。今のが終わったら開く");
      return;
    }
    if(waitingC || r.status == "drawing"){
      startDrawF(id, r);
    }
    else{
      queueC.push(id);
      toastF("お題が届いてる。受け入れ待ちをONにすると開く");
    }
  }).catch(function(){});
}
function startDrawF(id, r){
  if(busyC && drawC && drawC.id != id){
    if(queueC.indexOf(id) < 0){ queueC.push(id); }
    return;
  }
  let beginF = function(req){
    busyC = true;
    syncWaitingF();
    try{ localStorage.setItem("zakugakiDrawId", id); }catch(e){}
    drawC = { id: id, theme: req.theme, sketch: req.sketch, deadline: req.deadline, local: false };
    ansEditorC.resetF();
    try{
      let draft = localStorage.getItem("zakugakiDraft-" + id);
      if(draft){
        ansEditorC.loadF(draft, function(ok){
          if(ok){ toastF("途中までの絵を復元した"); }
        });
      }
    }catch(e){}
    $("drawThemeD").textContent = req.theme || "雑ガキ";
    $("drawMsgD").textContent = "";
    let refBoxD = $("refBoxD");
    if(req.sketch){
      refBoxD.hidden = false;
      $("refImgD").src = req.sketch;
      $("overlayCheckD").checked = true;
      ansEditorC.setOverlayF(req.sketch, true);
    }
    else{
      refBoxD.hidden = true;
      ansEditorC.setOverlayF(null, false);
    }
    if(drawRefC){ drawRefC.off(); }
    drawRefC = rootC.child("requests/" + id + "/deadline");
    drawRefC.on("value", function(snap){
      let dl = snap.val();
      if(drawC && drawC.id == id && dl && dl != drawC.deadline){
        if(dl > drawC.deadline){
          toastF("依頼者が1分追加した");
          beepF([880, 1174]);
        }
        drawC.deadline = dl;
      }
    });
    showViewF("drawViewD");
    beepF([659, 880, 1174]);
    if(navigator.vibrate){ navigator.vibrate(120); }
    startTimerF();
  };
  let beginWithSketchF = function(req){
    if(req.sketch || !req.hasSketch){ beginF(req); return; }
    fetchImgF(id, "sketch", function(src){
      req.sketch = src;
      beginF(req);
    });
  };
  if(r.status == "drawing" && r.deadline){
    beginWithSketchF(r);
    return;
  }
  rootC.child("requests/" + id).once("value").then(function(snap){
    let cur = snap.val();
    if(cur && cur.to == meC && cur.status == "drawing" && cur.deadline){
      beginWithSketchF(cur);
      return null;
    }
    if(cur && cur.to == meC && cur.status == "sent"){
      let deadline = nowF() + LIMIT_C;
      return rootC.child("requests/" + id).transaction(function(now){
        if(now == null){
          return { status: "waiting", from: "__retry__", theme: "", createdAt: 0 };
        }
        if(now.to != meC || now.status != "sent"){ return; }
        now.status = "drawing";
        now.deadline = deadline;
        return now;
      }).then(function(res){
        if(res.committed && res.snapshot.val() && res.snapshot.val().from == "__retry__"){
          rootC.child("requests/" + id).remove();
          toastF("そのお題はもう開けないみたい");
        }
        else if(res.committed){ beginWithSketchF(res.snapshot.val()); }
        else{ toastF("そのお題はもう開けないみたい"); }
      });
    }
    toastF("そのお題はもう開けないみたい");
    return null;
  }).catch(function(){
    toastF("お題を開けなかった");
  });
}
function startTimerF(){
  clearInterval(timerIntC);
  let tickF = function(){
    if(!drawC){ return; }
    let left = drawC.deadline - nowF();
    let tD = $("timerD");
    tD.textContent = fmtTimeF(left);
    tD.classList.toggle("warnC", left < 60000);
    if(left <= 0){
      clearInterval(timerIntC);
      beepF([1174, 880, 659, 880, 1174]);
      if(navigator.vibrate){ navigator.vibrate([200, 100, 200]); }
      toastF("時間切れ。今の絵で自動提出する");
      submitDrawF(true);
    }
  };
  tickF();
  timerIntC = setInterval(tickF, 250);
}
function endDrawF(){
  clearInterval(timerIntC);
  try{ localStorage.removeItem("zakugakiDrawId"); }catch(e){}
  if(drawRefC){ drawRefC.off(); drawRefC = null; }
  busyC = false;
  drawC = null;
  syncWaitingF();
  if(queueC.length > 0 && waitingC){
    let next = queueC.shift();
    rootC.child("requests/" + next).once("value").then(function(s){
      let r = s.val();
      if(r && r.to == meC && (r.status == "sent" || r.status == "drawing")){
        startDrawF(next, r);
      }
      else{
        endDrawF();
      }
    }).catch(function(){});
  }
  else{
    tryClaimPoolF();
  }
}
function submitDrawF(auto){
  if(!drawC){ return; }
  let cur = drawC;
  saveDraftF();
  let result = ansEditorC.exportF(768);
  if(result.length > 600000){ result = ansEditorC.exportF(512); }
  if(cur.local){
    clearDraftF(null);
    endDrawF();
    showViewF("statusViewD");
    $("statusTitleD").textContent = "お試し「" + cur.theme + "」";
    let bodyD = $("statusBodyD");
    let doneText = "提出した。";
    if(auto){ doneText = "時間切れで自動提出。"; }
    bodyD.innerHTML = '<p class="statusLineD">' + doneText +
      '<span class="statusSubD" style="display:block">お試しなのでDBには何も残らない。保存だけできる。</span></p><div data-result="1"></div>';
    renderResultF(bodyD.querySelector("[data-result]"), null,
      { theme: cur.theme, result: result, likes: null, comments: null }, true);
    return;
  }
  let btnD = $("submitDrawD");
  btnD.disabled = true;
  rootC.child("images/" + cur.id + "/result").set(result).then(function(){
  return rootC.child("requests/" + cur.id).transaction(function(now){
    if(now == null){
      return { status: "waiting", from: "__retry__", theme: "", createdAt: 0 };
    }
    if(now.to != meC){ return; }
    if(now.status != "drawing" && now.status != "sent"){ return; }
    now.status = "done";
    now.result = null;
    now.hasResult = true;
    now.sketch = null;
    now.hasSketch = null;
    now.doneAt = nowF();
    return now;
  });
  }).then(function(res){
    if(res.committed && res.snapshot.val() && res.snapshot.val().from == "__retry__"){
      rootC.child("requests/" + cur.id).remove();
      return false;
    }
    return res.committed;
  }).then(function(ok){
    btnD.disabled = false;
    if(!ok){
      toastF("提出できなかった。もう終わってる依頼かも");
      endDrawF();
      showViewF("homeViewD");
      renderHistF();
      return;
    }
    clearDraftF(cur.id);
    imgCacheC[cur.id + "/result"] = result;
    rootC.child("images/" + cur.id + "/sketch").remove();
    rootC.child("inbox/" + meC + "/" + cur.id).remove();
    if(auto){ toastF("時間切れで自動提出した"); }
    else{ toastF("提出した。おつかれさま"); }
    endDrawF();
    openStatusF(cur.id);
  }).catch(function(){
    btnD.disabled = false;
    $("drawMsgD").textContent = "提出に失敗した。接続を確認してもう一度押して。";
  });
}
function giveUpF(){
  if(!drawC){ return; }
  let cur = drawC;
  if(cur.local){
    clearDraftF(null);
    endDrawF();
    showViewF("homeViewD");
    return;
  }
  let giveBtnD = $("giveUpD");
  if(giveBtnD.getAttribute("data-armed") != "1"){
    giveBtnD.setAttribute("data-armed", "1");
    giveBtnD.textContent = "本当に回す？ もう一度押す";
    setTimeout(function(){
      giveBtnD.removeAttribute("data-armed");
      giveBtnD.textContent = "諦めて次へ回す";
    }, 5000);
    return;
  }
  giveBtnD.removeAttribute("data-armed");
  giveBtnD.textContent = "諦めて次へ回す";
  gaveUpC[cur.id] = true;
  clearDraftF(cur.id);
  rootC.child("requests/" + cur.id).transaction(function(now){
    if(now == null){
      return { status: "waiting", from: "__retry__", theme: "", createdAt: 0 };
    }
    if(now.to != meC){ return; }
    if(now.status != "drawing" && now.status != "sent"){ return; }
    now.status = "waiting";
    now.to = null;
    now.sentAt = null;
    now.deadline = null;
    return now;
  }).then(function(res){
    if(res.committed && res.snapshot.val() && res.snapshot.val().from == "__retry__"){
      rootC.child("requests/" + cur.id).remove();
      toastF("もう別の誰かに回ってたみたい");
    }
    else if(res.committed){
      rootC.child("inbox/" + meC + "/" + cur.id).remove();
      toastF("回した。次を待つ");
    }
    else{
      toastF("もう別の誰かに回ってたみたい");
    }
    endDrawF();
    showViewF("homeViewD");
    renderHistF();
  }).catch(function(){
    toastF("回せなかった");
  });
}
function testDrawF(){
  let theme = $("themeInputD").value.trim();
  if(theme == ""){ theme = "雑ガキ"; }
  let sketch = null;
  if(!reqEditorC.isBlankF()){ sketch = reqEditorC.exportF(512); }
  busyC = true;
  syncWaitingF();
  drawC = { id: null, theme: theme, sketch: sketch, deadline: nowF() + LIMIT_C, local: true };
  ansEditorC.resetF();
  try{
    let draft = localStorage.getItem("zakugakiDraft-test");
    if(draft){ ansEditorC.loadF(draft, null); }
  }catch(e){}
  $("drawThemeD").textContent = theme;
  $("drawMsgD").textContent = "お試し中。DBには送られない。";
  if(sketch){
    $("refBoxD").hidden = false;
    $("refImgD").src = sketch;
    $("overlayCheckD").checked = true;
    ansEditorC.setOverlayF(sketch, true);
  }
  else{
    $("refBoxD").hidden = true;
    ansEditorC.setOverlayF(null, false);
  }
  showViewF("drawViewD");
  startTimerF();
}

/* ================= 全部♡ =================
   zakugaki/allow か zakugakiChowa/allow が true の間だけ
   右上に「全部♡」が出て、全お題と画像・評価・コメントが見られる。 */
function allowOnF(){
  return allowC.a == true || allowC.b == true;
}
function syncAllowF(){
  $("allBtnD").hidden = !allowOnF();
  if(!allowOnF()){
    if(allRefC){ allRefC.off(); allRefC = null; }
    if(!$("allViewD").hidden){
      showViewF("homeViewD");
      renderHistF();
    }
  }
}
function openAllF(){
  if(!allowOnF() || !rootC){ return; }
  showViewF("allViewD");
  if(allRefC){ return; }
  allRefC = rootC.child("requests");
  allRefC.on("value", function(snap){
    renderAllF(snap.val() || {});
  }, function(){
    $("allListD").innerHTML = '<p class="emptyD">読み込めなかった。</p>';
  });
}
function renderAllF(all){
  let boxD = $("allListD");
  let drafts = {};
  let inputs = boxD.querySelectorAll("[data-draft]");
  for(let i = 0; i < inputs.length; i++){
    if(inputs[i].value){ drafts[inputs[i].getAttribute("data-draft")] = inputs[i].value; }
  }
  let ids = Object.keys(all).sort(function(a, b){
    return (all[b].createdAt || 0) - (all[a].createdAt || 0);
  });
  if(ids.length == 0){
    boxD.innerHTML = '<p class="emptyD">まだお題がない。</p>';
    return;
  }
  boxD.innerHTML = "";
  ids.forEach(function(id){
    let r = all[id];
    let itemD = document.createElement("div");
    itemD.className = "allItemD";
    let headD = document.createElement("h3");
    headD.textContent = r.theme || "雑ガキ";
    itemD.appendChild(headD);
    let metaD = document.createElement("div");
    metaD.className = "allMetaD";
    let lab = statusLabelF(r);
    metaD.textContent = lab[0];
    if(r.createdAt){ metaD.textContent += "・" + fmtWhenF(r.createdAt); }
    if(!r.result && !r.hasResult && (r.sketch || r.hasSketch)){ metaD.textContent += "・下の絵はお題の雑ガキ"; }
    itemD.appendChild(metaD);
    let bodyD = document.createElement("div");
    itemD.appendChild(bodyD);
    boxD.appendChild(itemD);
    let view = {};
    Object.keys(r).forEach(function(k){ view[k] = r[k]; });
    if(!view.result && view.sketch){ view.result = view.sketch; view.hasSketch = null; }
    renderResultF(bodyD, id, view, false, true);
    let inputD = bodyD.querySelector(".commentFormD input");
    if(inputD){
      inputD.setAttribute("data-draft", id);
      if(drafts[id]){ inputD.value = drafts[id]; }
    }
  });
}

/* ================= 待ち受け ================= */
function setWaitingF(on){
  waitingC = on;
  try{ localStorage.setItem("zakugakiWaiting", on ? "1" : "0"); }catch(e){}
  $("waitCheckD").checked = on;
  $("goWaitD").textContent = "受け入れ待ちをONにする";
  if(on){ $("goWaitD").textContent = "受け入れ待ちをOFFにする"; }
  if(!rootC){ return; }
  let ref = rootC.child("waiting/" + meC);
  if(on){
    ref.onDisconnect().remove();
    ref.set({
      at: firebase.database.ServerValue.TIMESTAMP,
      busy: busyC
    }).then(function(){
      toastF("受け入れ待ちON。お題が来たら自動で開く");
      if(queueC.length > 0 && !busyC){
        let next = queueC.shift();
        rootC.child("requests/" + next).once("value").then(function(s){
          let r = s.val();
          if(r && r.to == meC){ startDrawF(next, r); }
        });
      }
      tryClaimPoolF();
    }).catch(function(){
      toastF("待ち受けを登録できなかった");
    });
  }
  else{
    ref.onDisconnect().cancel();
    ref.remove();
    toastF("受け入れ待ちOFF");
  }
}

/* ================= 初期化 ================= */
function initF(){
  meC = localStorage.getItem("zakugakiMe") || "";
  if(meC == ""){
    meC = "u" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    localStorage.setItem("zakugakiMe", meC);
  }
  $("meIdD").textContent = "あなたの匿名ID: " + meC.slice(0, 10) + "…";
  reqEditorC = makeEditorF($("reqEditorD"));
  ansEditorC = makeEditorF($("ansEditorD"));
  ansEditorC.onChangeC = saveDraftSoonF;
  reqEditorC.onChangeC = saveReqDraftSoonF;
  $("themeInputD").addEventListener("input", saveReqDraftSoonF);
  document.addEventListener("visibilitychange", function(){
    if(document.hidden && drawC){ saveDraftF(); }
  });
  window.addEventListener("pagehide", function(){
    if(drawC){ saveDraftF(); }
  });
  try{
    let reqTheme = localStorage.getItem("zakugakiReqTheme");
    if(reqTheme){ $("themeInputD").value = reqTheme; }
    let reqDraft = localStorage.getItem("zakugakiReqDraft");
    if(reqDraft){ reqEditorC.loadF(reqDraft, null); }
  }catch(e){}

  $("goRequestD").addEventListener("click", function(){
    showViewF("requestViewD");
  });
  $("goWaitD").addEventListener("click", function(){
    setWaitingF(!waitingC);
  });
  $("waitCheckD").addEventListener("change", function(){
    setWaitingF(this.checked);
  });
  let backs = document.querySelectorAll("[data-back]");
  for(let i = 0; i < backs.length; i++){
    backs[i].addEventListener("click", function(){
      if(statusRefC){ statusRefC.off(); statusRefC = null; }
      statusIdC = "";
      showViewF("homeViewD");
      renderHistF();
    });
  }
  $("allBtnD").addEventListener("click", openAllF);
  $("sendReqD").addEventListener("click", sendRequestF);
  $("testReqD").addEventListener("click", testDrawF);
  $("submitDrawD").addEventListener("click", function(){ submitDrawF(false); });
  $("giveUpD").addEventListener("click", giveUpF);
  $("overlayCheckD").addEventListener("change", function(){
    if(drawC){
      ansEditorC.setOverlayF(drawC.sketch, this.checked);
    }
  });
  document.addEventListener("keydown", function(e){
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase() == "z"){
      if(!$("drawViewD").hidden){
        e.preventDefault();
        if(e.shiftKey){ ansEditorC.redoF(); }
        else{ ansEditorC.undoF(); }
      }
      else if(!$("requestViewD").hidden){
        e.preventDefault();
        if(e.shiftKey){ reqEditorC.redoF(); }
        else{ reqEditorC.undoF(); }
      }
    }
  });
  document.addEventListener("pointerdown", function(){
    if(!audioC){ beepF([]); }
  }, { once: true });

  try{
    firebase.initializeApp(firebaseConfig);
    dbC = firebase.database();
    rootC = dbC.ref("zakugakiChowa");
  }catch(e){
    $("connTextD").textContent = "DB接続失敗（お試しのみ）";
    $("connDotD").className = "offC";
    renderHistF();
    return;
  }
  dbC.ref(".info/connected").on("value", function(snap){
    let on = snap.val() == true;
    $("connDotD").className = "offC";
    $("connTextD").textContent = "切断中…再接続を待つ";
    if(on){
      $("connDotD").className = "onC";
      $("connTextD").textContent = "接続中";
    }
    if(on && waitingC){
      syncWaitingF();
    }
  });
  dbC.ref(".info/serverTimeOffset").on("value", function(snap){
    offsetC = snap.val() || 0;
  });
  rootC.child("waiting").on("value", function(snap){
    let w = snap.val() || {};
    let n = Object.keys(w).filter(function(k){
      return !(w[k] && w[k].busy);
    }).length;
    let suffix = "";
    if(waitingC){ suffix = "（あなた含む）"; }
    $("waitCountD").textContent = "待ち受け中 " + n + "人" + suffix;
  }, function(){
    $("waitCountD").textContent = "待ち受け人数は取得できない";
  });
  rootC.child("inbox/" + meC).on("child_added", onInboxF);
  try{
    if(localStorage.getItem("zakugakiWaiting") == "1"){
      setWaitingF(true);
    }
    else{
      let savedId = localStorage.getItem("zakugakiDrawId");
      if(savedId){ handleInboxF(savedId); }
    }
  }catch(e){}
  dbC.ref("zakugaki/allow").on("value", function(snap){
    allowC.a = snap.val() == true;
    syncAllowF();
  }, function(){});
  rootC.child("allow").on("value", function(snap){
    allowC.b = snap.val() == true;
    syncAllowF();
  }, function(){});
  pollIntC = setInterval(function(){
    pollTickC++;
    tryClaimPoolF();
    checkInboxF();
    if(pollTickC % 6 == 0){ sweepStuckF(); }
    if(waitingC){
      rootC.child("waiting/" + meC).update({
        at: firebase.database.ServerValue.TIMESTAMP,
        busy: busyC
      }).catch(function(){});
    }
  }, 10000);
  renderHistF();
}
document.addEventListener("DOMContentLoaded", initF);
