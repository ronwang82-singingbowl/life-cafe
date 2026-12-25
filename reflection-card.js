import { initializeApp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import { getFirestore, doc, getDocFromServer, runTransaction, serverTimestamp, Bytes } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $=id=>document.getElementById(id);
const FORMAT="life-cafe-reflection-card-v1", MAX_PHOTO=500000;
const texts=["title","gratitude","pride","strengths"];
const ids=["date","load","export","cardInput","import","photoInput","save",...texts];
const today=()=>new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Taipei"});
function validDate(d){
 if(typeof d!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;
 const [y,m,n]=d.split("-").map(Number);
 return y>=2026&&y<=2100&&m>=1&&m<=12&&n>=1&&n<=new Date(Date.UTC(y,m,0)).getUTCDate();
}
function mimeFor(a){
 if(a.length>=12&&a[0]===82&&a[1]===73&&a[2]===70&&a[3]===70&&a[8]===87&&a[9]===69&&a[10]===66&&a[11]===80)return "image/webp";
 if(a.length>=8&&a[0]===137&&a[1]===80&&a[2]===78&&a[3]===71&&a[4]===13&&a[5]===10&&a[6]===26&&a[7]===10)return "image/png";
 if(a.length>=3&&a[0]===255&&a[1]===216&&a[2]===255)return "image/jpeg";
 return "";
}
function validate(v){
 if(!v||!validDate(v.date))throw Error("日期不正確");
 for(const k of texts)if(typeof v[k]!=="string"||v[k].length>(k==="title"?180:12000))throw Error("文字欄位不正確或太長");
 if(!v.title.trim())throw Error("請填寫標題");
 if(typeof v.photoName!=="string"||!v.photoName||v.photoName.length>180)throw Error("照片檔名不正確");
 if(!(v.photo instanceof Uint8Array)||v.photo.length===0||v.photo.length>MAX_PHOTO||!mimeFor(v.photo)||mimeFor(v.photo)!==v.photoMime)throw Error("照片格式錯誤或超過 500 KB");
 return {date:v.date,year:Number(v.date.slice(0,4)),title:v.title,gratitude:v.gratitude,pride:v.pride,strengths:v.strengths,photoMime:v.photoMime,photoName:v.photoName,photo:v.photo};
}
function fromBackup(v){
 if(!v||v.format!==FORMAT||typeof v.photoBase64!=="string"||v.photoBase64.length>Math.ceil(MAX_PHOTO/3)*4)throw Error("回顧卡備份格式不正確");
 return validate({...v,photo:Bytes.fromBase64String(v.photoBase64).toUint8Array()});
}
function status(msg,kind="neutral"){$("status").textContent=msg;$("status").dataset.kind=kind;}
function errMsg(e){return e?.code==="permission-denied"?"沒有權限，請確認 Firebase 新規則已發布":e?.message||"未知錯誤";}
if(firebaseConfig.projectId!=="year-life-cafe"){$("login").disabled=true;status("Firebase 專案設定不正確","error");}
else{
 const app=initializeApp(firebaseConfig,"life-cafe"),auth=getAuth(app),db=getFirestore(app),provider=new GoogleAuthProvider();
 provider.setCustomParameters({prompt:"select_account"});
 let epoch=0,user=null,busy=false,dirty=false,loadedDate=null,revision=0,photo=null,photoMime="",photoName="",photoUrl=null;
 const active=(e,u)=>epoch===e&&user?.uid===u&&auth.currentUser?.uid===u;
 const ref=(uid,date)=>doc(db,"lifeCafeUsers",uid,"reflections",date);
 function controls(){
  for(const id of ids)$(id).disabled=busy||!user;
  $("logout").disabled=busy;
  $("save").disabled=busy||!user||!loadedDate;
  $("export").disabled=busy||!user||!loadedDate||!revision||dirty;
  for(const id of ["photoInput",...texts])$(id).disabled=busy||!user||!loadedDate;
 }
 function showPhoto(){
  if(photoUrl)URL.revokeObjectURL(photoUrl);
  photoUrl=null;$("photoPreview").removeAttribute("src");$("photoPreview").classList.add("hidden");$("photoEmpty").classList.remove("hidden");
  $("photoInfo").textContent="支援 JPEG、PNG、WebP，單張上限 500 KB；保留原始檔案內容。";
  if(photo){photoUrl=URL.createObjectURL(new Blob([photo],{type:photoMime}));$("photoPreview").src=photoUrl;$("photoPreview").classList.remove("hidden");$("photoEmpty").classList.add("hidden");$("photoInfo").textContent=photoName+" · "+Math.ceil(photo.length/1024)+" KB";}
 }
 function setForm(v,date,rev=0){
  loadedDate=date;revision=rev;$("date").value=date;
  for(const k of texts)$(k).value=v?.[k]||"";
  photo=v?.photo||null;photoName=v?.photoName||"";photoMime=v?.photoMime||"";
  $("photoInput").value="";showPhoto();dirty=false;
  $("revision").textContent=rev?"已儲存 · 雲端版本 "+rev:"尚無雲端卡片";
  controls();
 }
 function clear(){
  setForm(null,null,0);$("date").value="";$("cardInput").value="";$("revision").textContent="";$("privateArea").classList.add("hidden");
 }
 const discard=()=>!dirty||confirm("目前有尚未儲存的編輯。確定放棄？");
 async function fetchCard(uid,date){
  const snap=await getDocFromServer(ref(uid,date));
  if(!snap.exists())return null;
  const v=snap.data(),value=validate({...v,photo:v.photo.toUint8Array()});
  if(value.date!==date||!Number.isInteger(v.revision)||v.revision<1)throw Error("雲端卡片資料格式不正確");
  return {...value,revision:v.revision};
 }
 async function load(date){
  if(!user||busy||!validDate(date)){status("請選擇有效日期","warn");return;}
  const e=epoch,uid=user.uid;busy=true;controls();status("正在讀取私人回顧…");
  try{const v=await fetchCard(uid,date);if(!active(e,uid))return;setForm(v,date,v?.revision||0);$("privateArea").classList.remove("hidden");status(v?"已讀取雲端回顧卡":"這一天尚無回顧卡，可以新增或匯入。","good");}
  catch(err){if(active(e,uid)){if(loadedDate)$("date").value=loadedDate;status("讀取失敗："+errMsg(err),"error");}}
  finally{if(active(e,uid)){busy=false;controls();}}
 }
 for(const k of texts)$(k).addEventListener("input",()=>{dirty=true;controls();});
 $("date").addEventListener("change",()=>{const next=$("date").value;if(!discard()){ $("date").value=loadedDate||"";return;}load(next);});
 $("load").addEventListener("click",()=>{if(discard())load($("date").value);});
 $("photoInput").addEventListener("change",async()=>{
  const file=$("photoInput").files[0];if(!file||!user||busy)return;
  if(file.size>MAX_PHOTO){status("照片超過 500 KB；請選擇較小的相片。","warn");return;}
  const e=epoch,uid=user.uid,date=loadedDate;
  try{const a=new Uint8Array(await file.arrayBuffer());if(!active(e,uid)||date!==loadedDate||busy)return;const m=mimeFor(a);if(!m||!a.length)throw Error("照片無法辨識");photo=a;photoMime=m;photoName=file.name.slice(0,180);dirty=true;showPhoto();controls();status("照片已準備，尚未寫入雲端。");}
  catch(err){if(active(e,uid))status(errMsg(err),"error");}
 });
 $("import").addEventListener("click",async()=>{
  if(!user||busy)return;if(!discard())return;
  const file=$("cardInput").files[0];if(!file||file.size>800000){status("請選擇不超過 800 KB 的回顧卡 JSON。","warn");return;}
  const e=epoch,uid=user.uid;busy=true;controls();
  try{const value=fromBackup(JSON.parse(await file.text()));if(!active(e,uid))return;
   const exists=await fetchCard(uid,value.date);if(!active(e,uid))return;
   if(exists){status("這一天已有雲端回顧卡，不會覆蓋。可選日期查看。","warn");return;}
   setForm(value,value.date);dirty=true;$("revision").textContent="已預覽匯入內容，尚未儲存";status("照片與文字已預覽，確認後按「儲存至私人雲端」。","good");
  }catch(err){if(active(e,uid))status("無法匯入："+errMsg(err),"error");}
  finally{if(active(e,uid)){busy=false;controls();}}
 });
 $("save").addEventListener("click",async()=>{
  if(!user||busy||!loadedDate)return;
  let v;try{if($("date").value!==loadedDate)throw Error("請先讀取選定日期");v=validate({date:loadedDate,...Object.fromEntries(texts.map(k=>[k,$(k).value])),photo,photoMime,photoName});}catch(err){status(errMsg(err),"error");return;}
  const e=epoch,uid=user.uid,base=revision;busy=true;controls();status("正在儲存至私人 Firebase…");
  try{
   const rev=await runTransaction(db,async tx=>{
    const target=ref(uid,v.date),snap=await tx.get(target),old=snap.exists()?snap.data():null;
    if((old?.revision||0)!==base||(snap.exists()&&base===0))throw Error("其他裝置已建立或修改這張卡。請先複製目前文字並保留原始照片，再重新讀取。");
    tx.set(target,{...v,photo:Bytes.fromUint8Array(v.photo),version:1,revision:base+1,createdAt:old?old.createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
    return base+1;
   });
   if(!active(e,uid))return;setForm(v,v.date,rev);status("已儲存到雲端 ✓ "+v.date,"good");
  }catch(err){if(active(e,uid))status("尚未儲存："+errMsg(err)+"；目前照片與文字仍在畫面中。","error");}
  finally{if(active(e,uid)){busy=false;controls();}}
 });
 $("export").addEventListener("click",()=>{
  if(!loadedDate||!revision||dirty)return;
  try{const v=validate({date:loadedDate,...Object.fromEntries(texts.map(k=>[k,$(k).value])),photo,photoMime,photoName});
   const {photo:bytes,...rest}=v;const payload={format:FORMAT,...rest,photoBase64:Bytes.fromUint8Array(bytes).toBase64()};
   const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
   const a=document.createElement("a");a.href=url;a.download="life-cafe-"+v.date+"-reflection.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
   status("已匯出此張私人回顧卡。","good");
  }catch(err){status(errMsg(err),"error");}
 });
 $("login").addEventListener("click",async()=>{try{$("login").disabled=true;await signInWithPopup(auth,provider);}catch(err){status("登入失敗："+errMsg(err),"error");}finally{$("login").disabled=false;}});
 $("logout").addEventListener("click",async()=>{if(!discard())return;try{await signOut(auth);}catch(err){status("登出失敗："+errMsg(err),"error");}});
 window.addEventListener("beforeunload",event=>{if(dirty||busy){event.preventDefault();event.returnValue="";}});
 window.addEventListener("pageshow",event=>{if(event.persisted)location.reload();});
 onAuthStateChanged(auth,a=>{
  epoch++;busy=false;user=null;clear();$("login").classList.remove("hidden");$("logout").classList.add("hidden");
  if(!a){status("尚未登入，私人回顧不會顯示。");return;}
  if(!a.emailVerified||!a.providerData.some(p=>p.providerId==="google.com")){status("請使用生命回憶咖啡館的本人 Google 帳號。","error");return;}
  user=a;$("login").classList.add("hidden");$("logout").classList.remove("hidden");
  const param=new URLSearchParams(location.search).get("date");load(validDate(param)?param:today());
 });
}
