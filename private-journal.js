import { initializeApp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import { getFirestore, collection, doc, query, where, getDocsFromServer, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = id => document.getElementById(id);
const OWNER = "ronwang82@gmail.com";
const FORMAT = "life-cafe-private-journal-v1";
const MAX_TEXT = 12000;
const fields = ["date","title","gratitude","mind","blessing","meditationKnown","meditation","aiMinutes","darkMinutes","summary"];
const inputControls = [...fields,"save","reload","newEntry","export","import","importFile","yearSelect","monthSelect"];
const today = () => {
  const parts = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const get = k => parts.find(p=>p.type===k).value;
  return get("year")+"-"+get("month")+"-"+get("day");
};
const validDate = d => {
  if(typeof d!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y,m,day]=d.split("-").map(Number);
  return y>=2026 && y<=2100 && m>=1 && m<=12 && day>=1 && day<=new Date(Date.UTC(y,m,0)).getUTCDate();
};
const validMinutes = n => n===null || (Number.isInteger(n)&&n>=0&&n<=1440);
function validate(v) {
  if(!v || !validDate(v.date)) throw Error("日期格式不正確（需為 2026–2100 年的有效日期）");
  const year=Number(v.date.slice(0,4));
  if(v.year!==year) throw Error(v.date+"：年份與日期不一致");
  for(const k of ["title","gratitude","mind","blessing"]){
    if(typeof v[k]!=="string" || v[k].length>(k==="title"?180:MAX_TEXT)) throw Error(v.date+"：文字欄位格式或長度不正確");
  }
  if(v.meditation!==null && typeof v.meditation!=="boolean") throw Error(v.date+"：靜心狀態不正確");
  if(!validMinutes(v.aiMinutes)||!validMinutes(v.darkMinutes)) throw Error(v.date+"：分鐘數必須為 0–1440 的整數或未回報");
  if(typeof v.summary!=="boolean" || !["legacy-summary","personal-entry"].includes(v.source)) throw Error(v.date+"：來源或摘要狀態不正確");
  return {date:v.date,year,title:v.title,gratitude:v.gratitude,mind:v.mind,blessing:v.blessing,meditation:v.meditation,aiMinutes:v.aiMinutes,darkMinutes:v.darkMinutes,summary:v.summary,source:v.source};
}
function parseImport(payload) {
  if(!payload || payload.format!==FORMAT || !Array.isArray(payload.entries) || !payload.entries.length || payload.entries.length>28000) throw Error("備份格式不符或筆數不在 1–28000 範圍");
  const seen=new Set();
  return payload.entries.map(v=>{
    const entry=validate(v);
    if(seen.has(entry.date)) throw Error("匯入檔含重複日期："+entry.date);
    seen.add(entry.date);return entry;
  });
}
function emptyEntry(date) {return {date,year:Number(date.slice(0,4)),title:"",gratitude:"",mind:"",blessing:"",meditation:null,aiMinutes:null,darkMinutes:null,summary:false,source:"personal-entry"};}
function tell(message,kind="neutral"){$("status").textContent=message;$("status").dataset.kind=kind;}
function download(entries){
  const payload={format:FORMAT,exportedAt:new Date().toISOString(),entries};
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="life-cafe-private-journal-"+today()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
if(firebaseConfig.projectId!=="year-life-cafe") {
  $("login").disabled=true;tell("設定錯誤：此頁只能使用 year-life-cafe。","error");
} else {
  const app=initializeApp(firebaseConfig,"life-cafe");
  const auth=getAuth(app),db=getFirestore(app),provider=new GoogleAuthProvider();
  provider.setCustomParameters({prompt:"select_account"});
  let user=null,epoch=0,busy=false,dirty=false,loaded=false,year=Number(today().slice(0,4)),month=Number(today().slice(5,7)),records=new Map(),selected=null,expected=0,source="personal-entry";
  const owner = a=>!!a && a.email===OWNER && a.emailVerified && a.providerData.some(p=>p.providerId==="google.com");
  const active=(e,u)=>e===epoch && user?.uid===u && auth.currentUser?.uid===u;
  const journals=uid=>collection(db,"lifeCafeUsers",uid,"journals");
  const recordRef=(uid,date)=>doc(db,"lifeCafeUsers",uid,"journals",date);
  function controls(){
    for(const id of inputControls) $(id).disabled=busy||!user;
    $("save").disabled=busy||!user||!loaded||!selected;
    $("reload").disabled=busy||!user;
    $("newEntry").disabled=busy||!user||!loaded;
    $("date").disabled=busy||!user||!loaded||expected>0;
    $("meditation").disabled=busy||!user||!$("meditationKnown").checked;
    $("logout").disabled=busy;
    $("editorPanel").setAttribute("aria-busy",String(busy));
    for(const b of $("days").querySelectorAll("button")) b.disabled=busy||!loaded;
  }
  function cleanForm(){
    for(const key of fields){const f=$(key);if(f.type==="checkbox")f.checked=false;else f.value="";}
    $("revision").textContent="未選取紀錄";dirty=false;selected=null;expected=0;source="personal-entry";
  }
  function clearPrivate(){
    $("privateArea").classList.add("hidden");
    $("days").replaceChildren();$("entryCount").textContent="";$("importInfo").textContent="尚未選取檔案";
    $("importFile").value="";records.clear();cleanForm();loaded=false;
  }
  function allowDiscard(){return !dirty||confirm("有尚未儲存的文字。確定放棄這次編輯？");}
  function dateFor(y,m,d){return [y,String(m).padStart(2,"0"),String(d).padStart(2,"0")].join("-");}
  function preferredDate(){
    const t=today();
    return Number(t.slice(0,4))===year && Number(t.slice(5,7))===month ? t : dateFor(year,month,1);
  }
  function fill(entry,revision=0){
    selected=entry.date;expected=revision;source=entry.source;
    for(const f of ["date","title","gratitude","mind","blessing"]) $(f).value=entry[f];
    $("meditationKnown").checked=entry.meditation!==null;
    $("meditation").checked=entry.meditation===true;
    $("aiMinutes").value=entry.aiMinutes??"";
    $("darkMinutes").value=entry.darkMinutes??"";
    $("summary").checked=entry.summary;
    $("revision").textContent=revision?"雲端版本 "+revision+" · "+(entry.source==="legacy-summary"?"由舊網站匯入":"私人日記"):"尚未儲存的新日記";
    dirty=false;controls();renderCalendar();
  }
  function openDate(date) {
    const existing=records.get(date);
    fill(existing||emptyEntry(date),existing?.revision||0);
  }
  function renderCalendar(){
    $("yearSelect").value=String(year);$("monthSelect").value=String(month);
    const root=$("days");root.replaceChildren();
    const total=records.size;
    const monthCount=[...records.keys()].filter(d=>d.startsWith(dateFor(year,month,1).slice(0,7))).length;
    $("entryCount").textContent=loaded?year+" 年已記錄 "+total+" 天；本月 "+monthCount+" 天":"尚未取得雲端紀錄";
    if(!loaded)return;
    for(const d of ["日","一","二","三","四","五","六"]){const el=document.createElement("span");el.className="weekday";el.textContent=d;root.append(el);}
    for(let i=0;i<new Date(Date.UTC(year,month-1,1)).getUTCDay();i++)root.append(document.createElement("span"));
    for(let day=1;day<=new Date(Date.UTC(year,month,0)).getUTCDate();day++){
      const d=dateFor(year,month,day),b=document.createElement("button"),existing=records.get(d);
      b.type="button";b.className="calday"+(existing?" recorded":"")+(d===selected?" selected":"");
      b.textContent=String(day);b.setAttribute("aria-label",d+(existing?" 已記錄":" 尚無紀錄"));b.setAttribute("aria-pressed",String(d===selected));
      b.disabled=busy;b.addEventListener("click",()=>{if(busy||!loaded||!allowDiscard())return;openDate(d);});root.append(b);
    }
  }
  async function readYear(nextYear,nextMonth,focusDate){
    if(!user||busy)return;
    const uid=user.uid,e=epoch;busy=true;controls();tell("正在從雲端讀取 "+nextYear+" 年日記…");
    try {
      const snapshot=await getDocsFromServer(query(journals(uid),where("year","==",nextYear)));
      if(!active(e,uid))return;
      const next=new Map();
      snapshot.forEach(s=>{const v=s.data();const entry=validate(v); if(s.id!==entry.date||!Number.isInteger(v.revision)||v.revision<1)throw Error("雲端有無法辨識的日記，請先檢查資料");next.set(s.id,{...entry,revision:v.revision});});
      year=nextYear;month=nextMonth;records=next;loaded=true;
      openDate(focusDate||preferredDate());tell("雲端讀取完成｜"+year+" 年 "+records.size+" 篇。","good");return true;
    }catch(err){
      if(active(e,uid)){tell("無法讀取日記："+message(err)+"。未覆蓋目前的文字；請確認 Firebase 規則已發布並重新讀取。","error");renderCalendar();}
    }finally{if(active(e,uid)){busy=false;controls();}}
  }
  function message(err){if(err?.code==="permission-denied")return "沒有日記讀寫權限";if(err?.code==="unavailable")return "網路或 Firebase 暫時無法連線";return err?.message||"發生未知錯誤";}
  function readForm(){
    const date=$("date").value;
    const mins=k=>$(k).value===""?null:Number($(k).value);
    return validate({date,year:Number(date.slice(0,4)),title:$("title").value,gratitude:$("gratitude").value,mind:$("mind").value,blessing:$("blessing").value,meditation:$("meditationKnown").checked?$("meditation").checked:null,aiMinutes:mins("aiMinutes"),darkMinutes:mins("darkMinutes"),summary:$("summary").checked,source});
  }
  async function saveRecord(uid,entry,baseRevision){
    const ref=recordRef(uid,entry.date);
    return runTransaction(db,async tx=>{
      const snapshot=await tx.get(ref);
      const old=snapshot.exists()?snapshot.data():null;
      if((old?.revision||0)!==baseRevision || (snapshot.exists()&&baseRevision===0))throw Error("這天已被另一台裝置建立或修改。請先備份目前文字，再重新讀取，避免覆蓋較新的紀錄");
      const revision=baseRevision+1;
      tx.set(ref,{...entry,version:1,revision,createdAt:old?old.createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
      return revision;
    });
  }
  for(let y=2026;y<=2100;y++){const op=document.createElement("option");op.value=String(y);op.textContent=y+" 年";$("yearSelect").append(op);}
  for(let m=1;m<=12;m++){const op=document.createElement("option");op.value=String(m);op.textContent=m+" 月";$("monthSelect").append(op);}
  $("yearSelect").addEventListener("change",()=>{const next=Number($("yearSelect").value);if(!allowDiscard()){renderCalendar();return;}readYear(next,1);});
  $("monthSelect").addEventListener("change",()=>{const next=Number($("monthSelect").value);if(!allowDiscard()){renderCalendar();return;}month=next;openDate(preferredDate());});
  $("newEntry").addEventListener("click",()=>{if(!allowDiscard())return;const d=preferredDate();openDate(d);$("title").focus();});
  for(const key of fields)$(key).addEventListener("input",()=>{dirty=true;if(key==="meditationKnown"){if(!$("meditationKnown").checked)$("meditation").checked=false;controls();}});
  $("date").addEventListener("change",()=>{if(validDate($("date").value)&&!expected){selected=$("date").value;renderCalendar();}});
  $("reload").addEventListener("click",()=>{if(allowDiscard())readYear(year,month,selected&&Number(selected.slice(0,4))===year&&Number(selected.slice(5,7))===month?selected:undefined);});
  $("save").addEventListener("click",async()=>{
    if(!user||busy||!loaded)return;
    let entry;try{entry=readForm();}catch(err){tell(message(err),"error");return;}
    if(!entry.title.trim()&&!entry.gratitude.trim()&&!entry.mind.trim()&&!entry.blessing.trim()&&entry.meditation===null&&entry.aiMinutes===null&&entry.darkMinutes===null){tell("請至少填寫一項日記或習慣紀錄。","warn");return;}
    const e=epoch,uid=user.uid;busy=true;controls();tell("正在儲存至私人 Firebase…");
    try{
      const revision=await saveRecord(uid,entry,expected);
      if(!active(e,uid))return;
      dirty=false;
      const targetMonth=Number(entry.date.slice(5,7));
      if(entry.year!==year){fill(entry,revision);busy=false;const refreshed=await readYear(entry.year,targetMonth,entry.date);if(active(e,uid))tell(refreshed?"已儲存到雲端 ✓ "+entry.date:"已儲存到雲端 ✓ "+entry.date+"；但無法重新整理年度清單，請切換年份重新讀取。",refreshed?"good":"warn");}
      else{month=targetMonth;records.set(entry.date,{...entry,revision});fill(entry,revision);tell("已儲存到雲端 ✓ "+entry.date,"good");}
    }catch(err){if(active(e,uid))tell("尚未儲存："+message(err)+"。目前文字仍保留在畫面中。","error");}
    finally{if(active(e,uid)){busy=false;controls();}}
  });
  $("export").addEventListener("click",async()=>{
    if(!user||busy)return;
    const e=epoch,uid=user.uid;busy=true;controls();
    try{
      const snapshot=await getDocsFromServer(journals(uid));
      if(!active(e,uid))return;
      const entries=snapshot.docs.map(s=>validate(s.data())).sort((a,b)=>a.date.localeCompare(b.date));
      download(entries);tell("已匯出 "+entries.length+" 篇已儲存的私人日記。請妥善保管備份。","good");
    }catch(err){if(active(e,uid))tell("匯出失敗："+message(err),"error");}
    finally{if(active(e,uid)){busy=false;controls();}}
  });
  $("importFile").addEventListener("change",()=>{$("importInfo").textContent=$("importFile").files[0]?.name||"尚未選取檔案";});
  $("import").addEventListener("click",async()=>{
    if(!user||busy)return;
    if(dirty){tell("請先儲存或放棄目前編輯，再進行匯入。","warn");return;}
    const file=$("importFile").files[0];if(!file||file.size>30*1024*1024){tell("請選擇不超過 30MB 的 JSON 備份。","warn");return;}
    const e=epoch,uid=user.uid;let added=0,skipped=0;busy=true;controls();
    try{
      const entries=parseImport(JSON.parse(await file.text()));
      if(!active(e,uid))return;
      const range=entries.map(v=>v.date).sort();
      if(!confirm("確認匯入 "+entries.length+" 篇？\n日期："+range[0]+" ～ "+range.at(-1)+"\n已存在的日期會跳過，不會覆蓋。"))return;
      for(const entry of entries){
        if(!active(e,uid))return;
        const ref=recordRef(uid,entry.date);
        const created=await runTransaction(db,async tx=>{
          if((await tx.get(ref)).exists())return false;
          tx.set(ref,{...entry,version:1,revision:1,createdAt:serverTimestamp(),updatedAt:serverTimestamp()});return true;
        });
        if(created)added++;else skipped++;
        if(active(e,uid))$("importInfo").textContent="處理中：新增 "+added+" 篇，跳過 "+skipped+" 篇";
      }
      if(!active(e,uid))return;
      $("importInfo").textContent="完成：新增 "+added+" 篇，跳過 "+skipped+" 篇；沒有覆蓋舊資料";
      $("importFile").value="";dirty=false;
      busy=false;const refreshed=await readYear(year,month,selected&&Number(selected.slice(0,4))===year&&Number(selected.slice(5,7))===month?selected:undefined);
      if(active(e,uid))tell("匯入完成：新增 "+added+" 篇，跳過 "+skipped+" 篇。"+(refreshed?"":" 年度清單未能更新，請重新讀取。"),refreshed?"good":"warn");
    }catch(err){if(active(e,uid)){tell("匯入停止："+message(err)+"；本次已新增 "+added+" 篇，跳過 "+skipped+" 篇。可重新匯入，已存在日期仍會跳過。","error");}}
    finally{if(active(e,uid)){busy=false;controls();}}
  });
  $("login").addEventListener("click",async()=>{try{$("login").disabled=true;await signInWithPopup(auth,provider);}catch(err){tell("登入失敗："+message(err),"error");}finally{$("login").disabled=false;}});
  $("logout").addEventListener("click",async()=>{if(!allowDiscard())return;try{await signOut(auth);}catch(err){tell("登出失敗："+message(err),"error");}});
  window.addEventListener("beforeunload",event=>{if(dirty||busy){event.preventDefault();event.returnValue="";}});
  window.addEventListener("pageshow",event=>{if(event.persisted)location.reload();});
  onAuthStateChanged(auth,account=>{
    epoch++;busy=false;user=null;clearPrivate();
    $("login").classList.remove("hidden");$("logout").classList.add("hidden");$("userLabel").textContent="";
    if(!account){tell("尚未登入，日記不會顯示。");return;}
    if(!owner(account)){tell("這個帳號不是生命回憶咖啡館的本人帳號，私人日記不會讀取。請換用正確 Google 帳號。","error");return;}
    user=account;$("login").classList.add("hidden");$("logout").classList.remove("hidden");$("userLabel").textContent="已登入本人帳號";
    $("privateArea").classList.remove("hidden");
    year=Number(today().slice(0,4));month=Number(today().slice(5,7));renderCalendar();readYear(year,month);
  });
}
