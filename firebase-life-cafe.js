/* 2026 生命回憶咖啡館：可選雲端同步（僅個人編輯的目標與月份標記）
   不會改寫固定的公開年度內容或將圖片傳送到 Firestore。
   需要先在 Firebase Console 加入授權網域並部署私有存取規則。*/
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import { getFirestore, doc, getDocFromServer, setDoc, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";

import { firebaseConfig } from "./firebase-config.js";
const OWNER_EMAIL = "ronwang82@gmail.com";
const GOALS_KEY = "memoryCafeGoals2026v1";
const KEYS = ["finance","career","social","learning","family","giving","leisure","health"];
const ALLOWED = ["done","progress","pending","shifted"];
const $ = (id) => document.getElementById(id);
const status = $("cloudStatus");
const buttons = {
  login: $("cloudLogin"), logout: $("cloudLogout"), upload: $("cloudUseLocal"),
  download: $("cloudUseRemote"), export: $("cloudExport"), import: $("cloudImport")
};
const isConfigured = Boolean(
  firebaseConfig.apiKey &&
  firebaseConfig.appId &&
  firebaseConfig.projectId &&
  firebaseConfig.authDomain &&
  firebaseConfig.projectId !== "ron-care-journal"
);
if (!isConfigured) {
  // 新專案尚未完成時，停用雲端登入，但本機備份仍可使用。
  buttons.login.disabled = true;
  buttons.login.textContent = "尚未設定獨立 Firebase 專案";
  buttons.logout.hidden = true;
  buttons.upload.hidden = true;
  buttons.download.hidden = true;
  status.textContent = "🔒 尚未連接新的 Firebase 專案；資料仍在這台電腦。可先下載 JSON 備份。";
  status.dataset.state = "warn";
  buttons.export.addEventListener("click", () => {
    const bookmarks = {};
    const photos = {};
    for (let i=1;i<=12;i++) {
      const v = localStorage.getItem("yearCafeBookmark"+i);
      if(v === "yes" || v === "no") bookmarks[String(i)] = v==="yes";
      const p=localStorage.getItem("yearCafePhoto"+i);
      if(p && p.startsWith("data:image/")) photos[String(i)]=p;
    }
    const payload = {
      format: "life-cafe-local-backup-v1",
      exportedAt: new Date().toISOString(),
      version: 1,
      goals: JSON.parse(localStorage.getItem(GOALS_KEY)||"{}"),
      seen: JSON.parse(localStorage.getItem("yearCafeSeen")||"[]"),
      bookmarks, photos
    };
    const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
    const link=document.createElement("a");link.href=url;
    link.download="2026-life-cafe-backup-"+new Date().toISOString().slice(0,10)+".json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    status.textContent="✅ 已下載個人備份（含替換照片）；請妥善保管檔案。";
  });
  buttons.import.addEventListener("change",async(event)=>{
    const file=event.target.files?.[0];event.target.value="";
    if(!file || file.size>30*1024*1024) {status.textContent="匯入檔案不存在或超過 30MB";return;}
    try {
      const v=JSON.parse(await file.text());
      if(v.format!=="life-cafe-local-backup-v1")throw Error("備份格式不符");
      if(!confirm("確定匯入備份？這會覆蓋此瀏覽器現有的年度目標與收藏資料。"))return;
      localStorage.setItem(GOALS_KEY,JSON.stringify(v.goals||{}));
      localStorage.setItem("yearCafeSeen",JSON.stringify(v.seen||[]));
      for(let i=1;i<=12;i++){
        const key=String(i),b=v.bookmarks?.[key];
        if(typeof b==="boolean")localStorage.setItem("yearCafeBookmark"+i,b?"yes":"no");
        if(typeof v.photos?.[key]==="string" && v.photos[key].startsWith("data:image/"))
          localStorage.setItem("yearCafePhoto"+i,v.photos[key]);
      }
      location.reload();
    }catch(error){status.textContent="匯入失敗："+String(error.message||error);}
  });
} else {
const app = initializeApp(firebaseConfig, "life-cafe");
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });
let user = null;
let connected = false;
let choosing = false;
let busy = false;
let timer = null;
let cloudSnapshot = null;
let lastCloud = null;
let changeRevision = 0;

function inform(message, kind="neutral") {
  status.textContent = message;
  status.dataset.state = kind;
}
function buttonsState() {
  buttons.login.hidden = !!user;
  buttons.logout.hidden = !user;
  buttons.upload.hidden = !choosing;
  buttons.download.hidden = !choosing || !cloudSnapshot;
}
function isOwner(account) {
  return Boolean(account && account.email === OWNER_EMAIL && account.emailVerified);
}
function safeGoals(v) {
  const out = {};
  if(!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const k of KEYS) {
    const item = v[k];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const status = ALLOWED.includes(item.status) ? item.status : "progress";
    const memo = typeof item.memo === "string" ? item.memo.slice(0,1200) : "";
    out[k] = { status, memo };
  }
  return out;
}
function safeSeen(v) {
  if(!Array.isArray(v)) return [];
  return [...new Set(v.filter(n => Number.isInteger(n) && n>=1 && n<=12))].sort((a,b)=>a-b);
}
function safeBookmarks(v) {
  const b = {};
  if(!v || typeof v !== "object" || Array.isArray(v)) return b;
  for(let i=1;i<=12;i++) {
    if (typeof v[String(i)] === "boolean") b[String(i)] = v[String(i)];
  }
  return b;
}
function parseJSON(input, fallback) {
  try {return JSON.parse(input ?? "")}catch{return fallback}
}
function readLocal() {
  const bookmarks = {};
  for(let i=1;i<=12;i++) {
    const v = localStorage.getItem("yearCafeBookmark"+i);
    if(v === "yes" || v === "no") bookmarks[String(i)] = (v === "yes");
  }
  return {
    version: 1,
    goals: safeGoals(parseJSON(localStorage.getItem(GOALS_KEY), {})),
    seen: safeSeen(parseJSON(localStorage.getItem("yearCafeSeen"), [])),
    bookmarks
  };
}
function safeData(v) {
  return {version:1,goals:safeGoals(v?.goals),seen:safeSeen(v?.seen),bookmarks:safeBookmarks(v?.bookmarks)};
}
function same(a,b) {return JSON.stringify(safeData(a))===JSON.stringify(safeData(b));}
function writeLocal(v) {
  const data = safeData(v);
  localStorage.setItem(GOALS_KEY, JSON.stringify(data.goals));
  localStorage.setItem("yearCafeSeen", JSON.stringify(data.seen));
  for(let i=1;i<=12;i++) {
    const key="yearCafeBookmark"+i;
    if(Object.hasOwn(data.bookmarks,String(i))) localStorage.setItem(key,data.bookmarks[String(i)]?"yes":"no");
    else localStorage.removeItem(key);
  }
}
function recordRef(){return doc(db,"lifeCafeUsers",user.uid);}
function friendly(error) {
  const errors = {
    "auth/popup-blocked":"登入視窗被阻擋，請允許彈出式視窗",
    "auth/popup-closed-by-user":"已取消登入",
    "auth/unauthorized-domain":"請先在 Firebase Authentication 授權網域加入 ronwang82-singingbowl.github.io",
    "auth/network-request-failed":"無法連線，請檢查網路",
    "auth/invalid-api-key":"Firebase 設定的 API Key 可能已變更，請更新網站設定",
    "permission-denied":"Firestore 尚未允許此網站存取，請先發布生命咖啡館專用規則",
    "unavailable":"目前暫時無法連線，修改仍保存在目前瀏覽器",
    "cloud-conflict":"偵測到其他裝置更新雲端紀錄，已停止覆蓋。請重新讀取並選擇保留哪一份。"
  };
  return errors[error?.code] || (error?.message ? String(error.message).slice(0,130) : "操作失敗");
}
async function push() {
  if(!connected || !isOwner(user) || busy) return;
  const revisionAtStart=changeRevision;
  const payload=readLocal();
  busy=true;
  inform("正在同步到 Firebase…","working");
  try {
    // 比對最近已讀取的雲端狀態。另一台裝置若先寫入，不覆蓋它。
    await runTransaction(db,async tx=>{
      const snap=await tx.get(recordRef());
      if(!snap.exists() || !lastCloud || !same(snap.data(),lastCloud)){
        throw Object.assign(new Error("雲端資料已變更"),{code:"cloud-conflict"});
      }
      tx.set(recordRef(),{...payload,updatedAt:serverTimestamp()});
    });
    lastCloud=payload;
    inform("☁️ 已同步到私人 Firebase（目標與月份標記）","ok");
  } catch(error) {
    connected=false;
    choosing=false;
    cloudSnapshot=null;
    inform("同步已停止："+friendly(error)+"；本機紀錄沒有被刪除","error");
    buttonsState();
    // 遇到衝突時重新載入雲端快照，重新由使用者選擇。
    if(error?.code==="cloud-conflict")setTimeout(()=>{if(user)void reconcile();},150);
  } finally {
    busy=false;
    if(connected && revisionAtStart!==changeRevision){
      clearTimeout(timer);
      timer=setTimeout(()=>{void push();},500);
    }
  }
}
function onLocalChanged() {
  changeRevision++;
  if(!connected) return;
  clearTimeout(timer);
  timer=setTimeout(()=>{void push();},900);
}
window.addEventListener("lifeCafeLocalChanged",onLocalChanged);
async function reconcile() {
  if(!isOwner(user)) return;
  connected=false; choosing=false; cloudSnapshot=null;
  buttonsState(); inform("正在檢查雲端資料…","working");
  try {
    const snapshot=await getDocFromServer(recordRef());
    const cloud=snapshot.exists() ? safeData(snapshot.data()) : null;
    const local=readLocal();
    if(cloud && same(cloud,local)) {
      lastCloud=cloud;
      connected=true;
      inform("☁️ 已連線，這台電腦和雲端資料一致","ok");
    } else {
      cloudSnapshot=cloud;
      choosing=true;
      inform(cloud
        ? "發現本機與雲端紀錄不同。請先匯出備份，再選擇要保留哪份資料。"
        : "雲端尚無生命咖啡館紀錄。可將本機現有紀錄上傳作為第一份備份。","warn");
    }
  } catch(error) {
    inform("雲端無法讀取："+friendly(error)+"；目前仍使用本機儲存","error");
  }
  buttonsState();
}
buttons.login.addEventListener("click",async()=>{
  buttons.login.disabled=true;
  try{
    const result=await signInWithPopup(auth,provider);
    if(!isOwner(result.user)){
      await signOut(auth);
      inform("此網站的私人雲端紀錄僅允許擁有者的 Google 帳號存取","error");
    }
  }catch(error){inform("登入失敗："+friendly(error),"error")}
  finally{buttons.login.disabled=false}
});
buttons.logout.addEventListener("click",async()=>{
  clearTimeout(timer);
  connected=false;choosing=false;cloudSnapshot=null;lastCloud=null;
  await signOut(auth);
  inform("已登出；網站仍可在此瀏覽器使用本機紀錄");
  buttonsState();
});
buttons.upload.addEventListener("click",async()=>{
  if(!isOwner(user)||busy) return;
  const prompt=cloudSnapshot
    ? "確定要使用目前這台電腦的目標與月份紀錄覆蓋雲端版本嗎？建議先匯出備份。"
    : "確定要將此瀏覽器的目標與月份紀錄上傳至私人 Firebase 嗎？";
  if(!confirm(prompt))return;
  busy=true;inform("正在上傳本機紀錄…","working");
  try{
    const expected=cloudSnapshot;
    const payload=readLocal();
    await runTransaction(db,async tx=>{
      const snap=await tx.get(recordRef());
      const now=snap.exists()?safeData(snap.data()):null;
      if((expected===null && now!==null)||(expected!==null && (now===null||!same(now,expected)))){
        throw Object.assign(new Error("雲端資料已變更"),{code:"cloud-conflict"});
      }
      tx.set(recordRef(),{...payload,updatedAt:serverTimestamp()});
    });
    lastCloud=payload;
    connected=true;choosing=false;cloudSnapshot=null;
    inform("☁️ 本機紀錄已備份，之後修改將自動同步","ok");
  }catch(error){
    inform("上傳失敗："+friendly(error)+"；本機資料未刪除","error");
    if(error?.code==="cloud-conflict"){choosing=false;cloudSnapshot=null;setTimeout(()=>{if(user)void reconcile();},150);}
  }
  finally{busy=false;buttonsState()}
});
buttons.download.addEventListener("click",()=>{
  if(!cloudSnapshot)return;
  if(!confirm("確定用雲端紀錄取代此瀏覽器目前的目標與月份紀錄？建議先匯出本機備份。"))return;
  writeLocal(cloudSnapshot);
  location.reload(); // 重新初始化網站原本的目標卡片與月份章
});
onAuthStateChanged(auth,async(account)=>{
  clearTimeout(timer);
  connected=false;
  lastCloud=null;
  if(account && !isOwner(account)) {
    user=null;choosing=false;cloudSnapshot=null;buttonsState();
    await signOut(auth);
    inform("登入帳號不符合本網站私人雲端的擁有者","error");
    return;
  }
  user=account;
  buttonsState();
  if(account) await reconcile();
  else {choosing=false;cloudSnapshot=null;buttonsState();inform("🔒 目前只儲存在本機；Google 登入後可同步目標與月份標記")}
});
buttons.export.addEventListener("click",()=>{
  const photos={};
  for(let i=1;i<=12;i++){
    const value=localStorage.getItem("yearCafePhoto"+i);
    if(value?.startsWith("data:image/")) photos[String(i)]=value;
  }
  const data={format:"life-cafe-local-backup-v1",exportedAt:new Date().toISOString(),...readLocal(),photos};
  const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
  const link=document.createElement("a");link.href=URL.createObjectURL(blob);
  link.download="2026-life-cafe-backup-"+new Date().toISOString().slice(0,10)+".json";
  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  inform("已下載本機備份（包含已儲存的照片）。請妥善保管，備份檔含個人資料。","ok");
});
buttons.import.addEventListener("change",async(event)=>{
  const file=event.target.files?.[0];event.target.value="";
  if(!file)return;
  if(file.size>30*1024*1024){inform("備份檔超過 30MB，請確認檔案格式","error");return;}
  let data;
  try{data=JSON.parse(await file.text());}
  catch{inform("無法讀取 JSON 備份檔","error");return;}
  if(data?.format!=="life-cafe-local-backup-v1"){inform("備份格式不符合生命回憶咖啡館","error");return;}
  if(!confirm("匯入會覆蓋此瀏覽器的目標、月份標記與相同月份照片。是否繼續？"))return;
  try{
    writeLocal(data);
    if(data.photos && typeof data.photos==="object"){
      for(let i=1;i<=12;i++){
        const p=data.photos[String(i)];
        if(typeof p==="string" && p.startsWith("data:image/") && p.length < 8*1024*1024)
          localStorage.setItem("yearCafePhoto"+i,p);
      }
    }
    location.reload();
  }catch(error){inform("匯入未完成，可能是照片超出瀏覽器容量："+friendly(error),"error")}
});
buttonsState();
inform("🔒 目前只儲存在本機；Google 登入後可同步目標與月份標記");
}
