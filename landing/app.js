const $=s=>document.querySelector(s)
const svg=$('#scene svg')
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
function syncMotion(){
 if(!svg)return
 if(reduced.matches)svg.pauseAnimations()
 else svg.unpauseAnimations()
}
syncMotion()
reduced.addEventListener('change',syncMotion)
$('#menu').onclick=()=>$('#menu').setAttribute('aria-expanded',$('nav').classList.toggle('open'))
$('nav').onclick=()=>{$('nav').classList.remove('open');$('#menu').setAttribute('aria-expanded',false)}
const observer=new IntersectionObserver(entries=>entries.forEach(e=>{if(e.isIntersecting){e.target.classList.add('show');observer.unobserve(e.target)}}))
document.querySelectorAll('section').forEach(s=>observer.observe(s))
const steps=[
['Прибытие','Сверьте номер вагона с бронью и зафиксируйте подачу на свободный путь.','Путь','№ 3 · место 09','Подтвердить подачу'],
['Размещение','В вагоне две партии. Выберите для первой свободное место на складе.','Партия','01 · 14 палет','Разместить партию'],
['Проверка документов','Сверьте документы партии и зафиксируйте полученное подтверждение инспектора.','Место хранения','','Сохранить проверку'],
['Выдача','Проверка пройдена. Зафиксируйте выдачу первой партии. Вторая останется на складе.','Статус','Готова к выдаче','Выдать партию'],
['Партия выдана','Место освобождено. В истории вагона осталась запись о выдаче.','Партия 02','На хранении','Завершить']]
let place='А-12',index=0
function info(i){
 const row=(a,b)=>`<label>${a}<b>${b}</b></label>`
 return '<strong>Вагон 52804163</strong>'+row('Клиент','ТОО «Арна»')+row(steps[i][2],steps[i][3]||place)+row('Склад','СВХ № 1')
}
const modal=$('dialog')
function render(){
 const [title,text,,,action]=steps[index]
 $('#task').innerHTML=`<h3>${title}</h3><p>${text}</p>${info(index)}`+(index===1?'<label>Место<select><option>А-12</option><option>А-14</option></select></label>':index===2?'<label>Документы сверены<input type="checkbox"></label><label>Подтверждение получено<input type="checkbox"></label>':'')
 $('#next').textContent=action
 $('#next').disabled=index===2
}
$('#task').onchange=()=>{if(index===1)place=$('select').value;else $('#next').disabled=!!$('input:not(:checked)')}
$('#next').onclick=()=>++index===steps.length?modal.close():render()
$('#close').onclick=()=>modal.close()
document.querySelectorAll('.demo').forEach(b=>b.onclick=()=>{index=0;place='А-12';render();modal.showModal()})

if(svg){
// Run each example only while its panel is visible.
const visible=new Set()
const watch=new IntersectionObserver(entries=>{
 for(const e of entries){
  if(e.isIntersecting)visible.add(e.target)
  else visible.delete(e.target)
 }
},{threshold:.25})
function loop(panel,period,update){
 watch.observe(panel)
 let tick=0
 setInterval(()=>{
  if(!document.hidden && !reduced.matches && !modal.open && visible.has(panel))update(++tick)
 },period)
}
function swap(node,value){
 if(node.textContent===value)return
 node.textContent=value
 node.animate([{transform:'translateY(6px)',opacity:0,color:'#ff5a00'},{opacity:1,transform:'none'}],{duration:550,easing:'ease-out'})
}
const [track,wagon,bill]=document.querySelectorAll('.sample')
const bars=$('.bars')
bars.innerHTML='<div></div>'.repeat(12)
function occupy(count){
 Array.from(bars.children).forEach((bar,i)=>{
  bar.style.transitionDelay=Math.abs(i-Number($('output').value))*65+'ms'
  bar.classList.toggle('filled',i<count)
 })
 $('output').value=count
}
occupy(8)
loop(track,2600,t=>occupy([8,10,11,7,5][t%5]))
const lots=wagon.querySelectorAll('b')
loop(wagon,2200,t=>{
 const phase=t%6
 if(phase===3)swap(wagon.querySelector('strong'),'Вагон 53102896')
 if(phase===0)swap(wagon.querySelector('strong'),'Вагон 52804163')
 const places=[['—','—'],['А-12','—'],['А-12','Б-08'],['—','—'],['В-04','—'],['В-04','А-15']]
 places[phase].forEach((v,i)=>swap(lots[i],v))
})
const balance=bill.querySelectorAll('b')[1]
let due=30000
loop(bill,3000,t=>{
 const target=[30000,0,120000,75000][t%4]
 const start=performance.now(),from=due
 if(target===120000)swap(bill.querySelector('strong'),'Счёт № '+(184+Math.floor((t+2)/4)%3))
 function count(now){
  const progress=Math.min(1,(now-start)/800)
  due=target===120000?target:Math.round(target+(from-target)*(1-progress)**3)
  balance.textContent=due?due.toLocaleString('ru-RU')+' ₸':'Оплачено'
  if(progress<1 && due!==target)requestAnimationFrame(count)
 }
 requestAnimationFrame(count)
})

const list=$('#list')
list.innerHTML=steps.slice(0,4).map(([title,text],i)=>
 `<button aria-controls="step${i}">0${i+1}　${title}<span>+</span></button><div id="step${i}"><div><p>${text}</p></div></div>`).join('')
const buttons=list.querySelectorAll('button')
let active=0,manual=false
function select(i){
 active=i
 buttons.forEach((b,j)=>{
  b.setAttribute('aria-expanded',j===i)
  b.nextElementSibling.setAttribute('aria-hidden',j!==i)
 })
 $('#card').innerHTML=info(i)
}
buttons.forEach((button,i)=>button.onclick=()=>{
 manual=true
 list.classList.add('manual')
 select(i)
})
select(0)
const progress=()=>list.querySelector('[aria-expanded=true]').getAnimations({subtree:true}).find(a=>a.animationName==='progress')
watch.observe(list)
setInterval(()=>{
 const running=visible.has(list)&&!manual&&!reduced.matches&&!modal.open&&!document.hidden&&!list.matches(':focus-within')
 list.classList.toggle('running',running)
 if(running && progress()?.playState==='finished')select((active+1)%buttons.length)
},200)

}
