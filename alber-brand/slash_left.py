from pathlib import Path
import re,zipfile
exec(Path('create.py').read_text().split("cards=''")[0])
out=Path('slash-left')
out.mkdir(exist_ok=True)
bars=path(''.join(f'M{x} 0l22 52h16l-22 -52Z' for x in (0,22,44)),orange)
p,w=word('ALB',gap=5)
x=w+3
r=x+82*60/52+4
logo=svg(move(p+move(bars,x,0,60/52)+move(word('R')[0],r),4,4),round(r+65,3),68,'Три полосы')
icon=svg(move(bars,9,24),100,100,'Три полосы')
for name,art in [('logo',logo),('icon',icon)]:
    for mode,g in [('color',art),('black',mono(art)),('reverse',art.replace(ink,'#ffffff'))]:
        (out/f'ALBER-{name}-{mode}.svg').write_text(g)
page=Path('../landing/Terminal.html').read_text().replace('<i></i>Terminal',logo).replace('/// Terminal','ALBER').replace('Terminal','ALBER')
page=page.replace('</head>','<style>.logo svg{width:143px;margin:0;display:block}@media(max-width:650px){.logo svg{width:108px}}</style></head>')
(out/'preview.html').write_text(page)
(out/'mark.html').write_text('<!doctype html><meta charset="utf-8"><title>ALBER</title><style>body{margin:0}main{background:white;padding:6% 10%}svg{display:block;width:100%}</style><main>'+logo+'</main>')
