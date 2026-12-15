from pathlib import Path
import zipfile,xml.etree.ElementTree as ET
ink='#131417'
orange='#ff5800'
def path(d,c=ink):
    return f'<path fill="{c}" fill-rule="evenodd" d="{d}"/>'
def move(g,x=0,y=0,s=1,w=1,k=0):
    return f'<g transform="translate({x} {y}) scale({s*w} {s}) skewX({k})">{g}</g>'
# Original lettering. Cap height 60 units.
glyphs={
'A':(64,'M0 60 23 0H41L64 60H47L43 49H20L16 60ZM25 36H38L31.5 16Z'),
'L':(45,'M0 0H16V46H45V60H0Z'),
'B':(53,'M0 0H30Q51 0 51 16Q51 25 42 29Q53 32 53 43Q53 60 31 60H0ZM16 12V24H29Q35 24 35 18T29 12ZM16 35V48H30Q37 48 37 41.5T30 35Z'),
'E':(48,'M0 0H47V13H16V23H44V36H16V47H48V60H0Z'),
'R':(57,'M0 0H30Q54 0 54 21Q54 34 42 39L57 60H38L26 42H16V60H0ZM16 13V29H29Q38 29 38 21T29 13Z'),
'l':(15,'M0 -2H15V60H0Z'),
'e':(49,'M48 41H15Q17 51 29 49Q34 49 39 44L47 52Q41 61 25 61C-9 61 -8 12 25 12Q50 12 48 41ZM15 32H34Q33 24 25 24Q17 24 15 32Z'),
'r':(32,'M0 13H14V21Q20 10 32 13V28Q15 26 15 41V60H0Z')}
def word(t='ALBER',gap=5,slant=0,wide=1,split=False):
    x=0;g=''
    for i,a in enumerate(t):
        w,d=glyphs[a]
        g+=move(path(d,orange if split and i<2 else ink),x)
        x+=w+gap
    return move(g,9 if slant else 0,0,1,wide,slant),round((x-gap)*wide)+(10 if slant else 0)
# Emblems on a 100-unit square.
data=[
('Сквозной путь','Вход и выход соединены в перекладине буквы A. Две стороны ворот образуют один маршрут.',
path('M2 89 37 10H61L36 66H54L44 89Z')+path('M68 20 98 89H73L64 67H43L52 47H60Z',orange),word(gap=4)),
('Сцепка','Наклонная стойка А и две секции B образуют монограмму. Оранжевая деталь замыкает сцепку.',
path('M1 89 33 11H54L23 89Z')+path('M61 11H71C99 11 104 41 86 50C105 61 97 89 71 89H34L42 69H70C81 69 81 57 70 57H47L53 42H70C80 42 80 30 70 30H54Z',orange),word(slant=-9,gap=4)),
('Передача','Две встречные скобки держат груз между ними. По отдельности они обозначают «возьми» и «отдай».',
path('M43 4 7 25V76L43 96V74L25 64V36L43 26Z')+path('M57 4 93 25V76L57 96V74L75 64V36L57 26Z',orange)+path('M50 33 65 42V59L50 68 35 59V42Z'),word('AlBer',gap=4)),
('Стрелка','Две колеи сходятся в вершине А. Ответвление напоминает о железнодорожном тупике.',
path('M0 91 36 9H54L18 91ZM27 91 63 9 72 30 45 91Z')+path('M55 91 76 43 97 91H79L76 83 73 91Z',orange),word(gap=7,wide=.86)),
('Ворота','Крыша и проём склада складываются в A. Полосы обозначают поднимающиеся ворота.',
path('M6 87V35L50 9 94 35V87H74V46L50 32 26 46V87Z')+path('M34 53H66V65H34ZM34 73H66V87H34Z',orange),word('AlBer',gap=5,wide=1.04)),
('Два рейса','Верхняя стрелка B входит в терминал, нижняя возвращается. Обе части читаются и в одном цвете.',
path('M10 5H67Q95 5 95 27Q95 47 69 47H57L45 37H69Q79 37 79 29T69 21H46V11L20 31 40 47H10Z',orange)+path('M10 53H44V64H29V77H54V87L80 67 62 53H73Q97 53 97 74Q97 95 69 95H10Z'),word(gap=4)),
('Пандус','Изометрический знак AL. Две грани показывают, как груз проходит через склад.',
path('M49 3 91 27 73 37 49 24 26 37V65L38 72V46L55 36V96L8 69V27Z')+path('M63 45 81 35V57L95 49V71L63 90Z',orange),word(gap=6,wide=.98)),
('Оборот','Две петли маршрута встречаются в середине. Разрывы оставляют место для приёмки и выдачи.',
path('M48 10H30C-5 10 -5 60 30 60H70C80 60 80 73 70 73H53V91H70C105 91 105 41 70 41H30C20 41 20 28 30 28H48Z')+path('M56 10H70Q90 10 95 32H75Q74 28 68 28H56ZM44 91H30Q10 91 5 69H25Q26 73 32 73H44Z',orange),word('AlBer',gap=3,slant=-9)),
('Колёсная пара','Профиль колеса и две линии рельсов. Открытая дуга передаёт движение состава.',
path('M2 24H55A32 32 0 1 1 23 56H42A13 13 0 1 0 55 43H10ZM8 81H29L37 89H8Z')+path('M32 11H89L98 30H83Q70 16 44 18H32ZM50 56A6 6 0 1 0 62 56A6 6 0 1 0 50 56Z',orange),word(slant=-10,gap=3,wide=1.06)),
('Между','Два угловых штриха стоят прямо между AL и BER. Отдельно работают как знак движения в обе стороны.',
path('M2 50 32 15H55L25 50 42 70 30 84Z')+path('M98 50 68 85H45L75 50 58 30 70 16Z',orange),None),
('Маршрутный лист','Загнутый угол документа и две строки учёта образуют букву B.',
path('M14 6H56V40H85Q82 47 75 50C103 61 92 94 64 94H14ZM30 19H47V25H30ZM30 32H47V38H30ZM32 59V77H61Q73 77 73 68T61 59Z')+path('M63 6 91 33H63Z',orange),word('AlBer',gap=5)),
('Эстафета','Две сложенные ленты образуют силуэт летящей птицы. Оранжевая лента принимает движение у чёрной.',
path('M1 19H30L51 53 41 71Z')+path('M38 19H56L64 31 76 12H99L51 89 42 74 56 52Z',orange),word(gap=7,wide=1.03))]
def svg(g,w,h,label):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="ALBER · {label}">{g}</svg>'
def mono(s):
    return s.replace(orange,ink)
cards=''
for n,(name,meaning,mark,typeface) in enumerate(data,1):
    num=f'{n:02}'
    icon=svg(mark,100,100,name)
    if typeface:
        letters,width=typeface
        logo=svg(move(mark,3,3,.94)+move(letters,108,20),width+115,100,name)
    else:
        left,l=word('AL',gap=4)
        right,r=word('BER',gap=4)
        logo=svg(move(left,4,20)+move(mark,l+5,9,.82)+move(right,l+92,20),l+r+100,100,name)
    folder=Path('SVG')/num
    folder.mkdir(parents=True,exist_ok=True)
    for key,s in [('logo',logo),('symbol',icon)]:
        for variant,value in [('color',s),('black',mono(s)),('white',mono(s).replace(ink,'#ffffff'))]:
            ET.fromstring(value)
            (folder/f'ALBER-{num}-{key}-{variant}.svg').write_text(value)
    cards+=f'''<article><header><b>{num}</b> {name}<button aria-label="Выбрать {num}" aria-pressed="false">☆</button></header>
<div class="logo">{logo}</div><aside><div class="mini">{icon}</div><div class="dark">{icon.replace(ink,'white')}</div><div class="small">{mono(icon)}</div><div class="tiny">{icon}</div></aside>
<p>{meaning}</p></article>'''
page=Path('layout.tpl').read_text().replace('CARDS',cards)
Path('ALBER.html').write_text(page)
with zipfile.ZipFile('ALBER.zip','w',zipfile.ZIP_DEFLATED) as z:
    for f in [Path('ALBER.html'),*sorted(Path('SVG').glob('*/*.svg'))]:
        z.write(f)
