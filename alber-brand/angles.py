from pathlib import Path
import math,json
exec(Path('create.py').read_text().split("cards=''")[0])
out=Path('angles')
out.mkdir(exist_ok=True)
p,w=word('ALB',gap=5)
tail=word('R')[0]
def bars(offsets,rotate=False):
    pts=[[(x+max(0,d),0),(x+16+max(0,d),0),(x+16+max(0,-d),52),(x+max(0,-d),52)] for x,d in zip((0,22,44),offsets)]
    if rotate:pts=[[(52-y,x) for x,y in row] for row in pts]
    return pts
def make(pts,title):
    shape=path(''.join('M'+' '.join(f'{x},{y}' for x,y in row)+'Z' for row in pts),orange)
    width=max(x for row in pts for x,y in row)
    height=max(y for row in pts for x,y in row)
    factor=60/height
    iw=width*factor
    start=w+5
    r=start+iw+5
    logo=svg(move(p+move(shape,start,0,factor)+move(tail,r),4,4),round(r+65,3),68,title)
    scale=84/max(width,height)
    icon=svg(move(shape,50-width*scale/2,50-height*scale/2,scale),100,100,title)
    return logo,icon
variants=[]
for side,label in [(1,'вправо'),(-1,'влево')]:
    for d in (11,22,35):
        variants.append((f'{round(math.degrees(math.atan(d/52)))}° {label}',bars([side*d]*3)))
for d,label in [(-13,'Подъём'),(0,'Горизонталь'),(13,'Спуск')]:
    variants.append((label,bars([d]*3,True)))
variants+=[('Вертикаль',bars([0]*3)),('Веер',[[ (x+i*10,0),(x+16+i*10,0),(x+26,52),(x+10,52)] for i,x in enumerate([0,22,44])]),('Обратный веер',[[ (x+10,0),(x+26,0),(x+16+i*10,52),(x+i*10,52)] for i,x in enumerate([0,22,44])])]
cards=''
for n,(title,pts) in enumerate(variants,1):
    number=f'{n:02}'
    logo,icon=make(pts,title)
    for key,val in [('logo',logo),('icon',icon)]:
        (out/f'ALBER-{number}-{key}.svg').write_text(val)
    cards+=f'<button aria-pressed="false"><div><b>{number}</b>{title}<aside>{icon}</aside></div><main>{logo}</main></button>'
page="""<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ALBER — 12 направлений</title>
<style>
*{box-sizing:border-box}body{background:#f3f3f5;margin:0;color:#131417;font:16px Arial,sans-serif}section{padding:32px;max-width:1540px;margin:auto}header,div{display:flex;align-items:center;gap:14px}header{justify-content:space-between;margin-bottom:24px}h1{font-size:28px;margin:0;letter-spacing:-1px}article{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}button{border:none;background:white;color:#55555b;cursor:pointer;padding:20px 28px 34px;border-radius:20px;font:600 16px Arial}button:hover{box-shadow:inset 0 0 0 2px #bbb}b{color:#c24100}aside{margin-left:auto;width:42px;border-radius:11px;background:#161616;padding:5px}main{margin:22px auto 4px;max-width:370px}svg{width:100%;display:block}button[aria-pressed=true]{box-shadow:inset 0 0 0 3px #ff5800}nav button{font-size:14px;padding:12px 16px;color:white;background:#18181b}.short article button[aria-pressed=false]{display:none}.board nav{display:none}@media(max-width:920px){article{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:620px){section{padding:14px}article{grid-template-columns:1fr}header{flex-wrap:wrap}h1{font-size:23px}}
</style><section><header><h1>ALBER　/　Направление полос</h1><nav>Нажмите на логотипы　<button disabled>Сравнить · 0</button></nav></header><article>"""+cards+"""</article></section><script>
if(location.hash==='#board')document.body.classList.add('board')
const filter=document.querySelector('nav button')
const update=()=>{const n=document.querySelectorAll('article [aria-pressed=true]').length;if(!n)document.body.classList.remove('short');filter.disabled=!n;filter.textContent=document.body.classList.contains('short')?'Показать все':'Сравнить · '+n}
filter.onclick=()=>{document.body.classList.toggle('short');update()}
document.querySelectorAll('article button').forEach(b=>b.onclick=()=>{b.setAttribute('aria-pressed',b.getAttribute('aria-pressed')!=='true');update()})
</script></html>"""
(out/'ALBER.html').write_text(page)
