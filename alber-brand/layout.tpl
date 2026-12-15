<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ALBER · 12 направлений</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f3f5;color:#131417;font:16px Arial,sans-serif}main{max-width:1560px;padding:38px;margin:auto}
section,header,aside,nav{display:flex;align-items:center;gap:14px}section{justify-content:space-between;margin-bottom:26px}h1{margin:0;font-size:38px;letter-spacing:-2px}em{font-style:normal;color:#ff5800}h2{font-size:18px;margin:4px 0;font-weight:500;letter-spacing:-.4px}button{border:0;cursor:pointer;background:white;color:inherit;border-radius:10px;font:inherit;padding:12px}button[aria-pressed=true]{color:white;background:#18181b}button:hover{color:#ff5800}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}article{padding:20px 24px;background:white;border:1px solid #e7e7eb;border-radius:22px;min-width:0}header{font-weight:bold;color:#535359;font-size:15px}b{color:#ff5800}header button{margin-left:auto;padding:0 4px;font-size:25px}header button[aria-pressed=true]{background:transparent;color:#ff5800}svg{display:block;width:100%}.logo{height:144px;display:grid;place-items:center}.logo svg{width:90%;max-height:110px}
aside{border-top:1px solid #eee;padding-top:14px;justify-content:center;gap:22px}.mini,.dark{width:46px;padding:5px;background:#f2f2f4;border-radius:12px}.dark{background:#151519}.small{width:27px}.tiny{width:16px}p{font-size:14px;color:#535359;line-height:1.4;margin:14px 0 0;min-height:40px}.mono path[fill="#ff5800"]{fill:#131417}.mono .dark path{fill:white}.only article:not(.chosen){display:none}#hint{display:none}.only:not(:has(.chosen)) #hint{display:block}
@media(max-width:1090px){.grid{grid-template-columns:repeat(2,1fr)}section{align-items:start;flex-direction:column}}
@media(max-width:680px){main{padding:16px}.grid{grid-template-columns:1fr}nav{gap:6px;font-size:14px}.logo{height:120px}}
@page{size:420mm 470mm;margin:0}
@media print{*{print-color-adjust:exact}nav,button{display:none}.grid{grid-template-columns:repeat(3,1fr)}article{break-inside:avoid}}
.board nav,.board button{display:none}
</style><main><section><div><h1><em>AL</em>BER</h1><h2>AL — возьми. BER — отдай. ALBER — весь процесс между этими действиями.</h2></div><nav><button id="mono" aria-pressed="false">Один цвет</button><button id="only" aria-pressed="false">Избранное · 0</button></nav></section><div id="hint">Отметьте варианты звёздочкой, чтобы сравнить их здесь.</div><div class="grid">CARDS</div></main>
<script>
const body=document.body
if(location.hash==='#board')body.classList.add('board')
for(const id of ['only','mono'])document.getElementById(id).onclick=function(){this.setAttribute('aria-pressed',body.classList.toggle(id))}
const choices=document.querySelectorAll('header button')
function choose(b,on){
 b.closest('article').classList.toggle('chosen',on)
 b.textContent=on?'★':'☆'
 b.setAttribute('aria-pressed',on)
 document.querySelector('#only').textContent='Избранное · '+document.querySelectorAll('.chosen').length
}
choices.forEach((b,i)=>{
 try{choose(b,localStorage.getItem('alber-mark-'+i)==='1')}catch{}
 b.onclick=()=>{let on=b.getAttribute('aria-pressed')!=='true';choose(b,on);try{localStorage.setItem('alber-mark-'+i,on?'1':'0')}catch{}}
})
</script></html>
