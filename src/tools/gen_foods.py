"""Generates js/foods.js from tools/foodref/foodref.json. Run from src/: python3 tools/gen_foods.py

Flags per row (spec: 脂肪帳本 v9.2 §3.5, §3.3.2-7):
  asCooked   the measured value already contains its cooking or frying oil (炒, 炸, prepared dishes): no oil is added
             for the method the row was measured with.
  rowMethod  where that oil came from: stirfry | deepfry | panfry | none. none = a plain-cooked base or a finished
             product (white toast, dumplings, fried tofu bought ready-made).
  prefried   (asCooked + none only) the product was deep-fried or is oily as bought (炸豆皮, 油豆腐, 麵筋, 烤雞);
             false for steamed / boiled / baked products (水餃, 包子, 吐司): those still take oil when pan-fried again.
  pairKey    the same food cooked another way (高麗菜（燙）↔ 高麗菜（炒）), used when the final method disagrees with
             the row the model picked.
  group      coarse food group for the plausibility check (§3.7).
  includes   toppings a whole-dish row already contains (擔仔麵 includes 肉燥), so they are not added twice.
"""
import json, re, pathlib

d = json.load(open('tools/foodref/foodref.json'))

FRIED = re.compile(r'炸|唐揚|天婦羅(?!（甜不辣）)|薯條|油條|洋芋片|鹽酥|可樂餅|春捲|油豆腐|豆皮（|炸豆皮|麵筋|甜甜圈')
STIRFRY = re.compile(r'炒(?!／煎)|麻婆|糖醋|燴|金平')
PANFRY = re.compile(r'煎餃|鍋貼|荷包蛋（加油|蚵仔煎|蔥油餅|餡餅|水煎包|韭菜盒子|玉子燒|大阪燒|漢堡排|棺材板|蛋餅')
# Rows measured without added oil although their name says 炒 / 煎 (八訂 焼き is dry-pan cooking).
DRY_COOKED = {'豬絞肉（炒）', '牛絞肉（炒）', '雞絞肉（炒／煎）', '荷包蛋（不加油）', '煎蛋（不加油）', '蘿蔔糕（未煎）'}
# Bases that are not oil-cooked, although TFND files them with prepared foods.
PLAIN_BASES = {'板豆腐', '嫩豆腐', '雞蛋豆腐', '豆干', '五香豆干', '黑豆干', '豆干絲', '百頁豆腐', '麵腸', '饅頭', '花捲', '熱狗', '豆腐皮', '凍豆腐'}
# Finished products that were deep-fried or are oily as bought (do not add pan-fry oil again; spec 3.5).
PREFRIED = {'油條', '甜甜圈', '洋芋片', '油豆腐', '炸豆皮', '麵筋（油炸）', '烤雞（去骨）', '烤雞翅', '肉鬆（肉酥）'}
# Toppings: oil or fat added on top; never get cooking oil.
TOPPINGS = {'豬油', '芝麻醬（麻醬）', '炸醬', '肉燥', '油蔥酥', '沙拉醬（美乃滋）', '人造奶油（乳瑪琳）', '奶酥醬', '香油（白芝麻油）',
            '辣油（紅辣椒油）', '沙茶醬', '花生粉', '起司片'}
STEWED = {'親子丼料（不含飯）', '牛丼料（不含飯）', '馬鈴薯燉肉', '泡麵（整碗含湯）', '雞肉咖哩（醬料部分）', '豬肉咖哩（醬料部分）', '涼拌豆芽（韓式）'}
INCLUDES = {'擔仔麵（含肉燥，不含湯）': ['肉燥'], '火腿蛋三明治': ['沙拉醬（美乃滋）']}

# Rows the keyword rules file under the wrong group (荷包蛋 by 包, 蘿蔔糕 by 蘿蔔, 木瓜牛奶 by 牛, 帶皮雞胸/雞腿 as lean…),
# which skewed the no-oil fat bounds of §3.7 (v14/v15 reviews).
GROUP_FIX = {
    "豆皮壽司": "starch", "炒粿仔條": "starch", "蚵仔煎（不含醬）": "mixed", "韭菜盒子": "starch", "油條": "starch",
    "天婦羅（甜不辣）": "starch", "豬血糕": "starch", "棺材板": "starch", "火腿蛋三明治": "mixed", "披薩（夏威夷）": "mixed",
    "蘿蔔糕（未煎）": "starch", "銅鑼燒": "starch", "布丁": "dairy", "冰淇淋（香草）": "dairy", "鳳梨酥": "starch",
    "荷包蛋（加油 1 小匙）": "egg", "荷包蛋（不加油）": "egg", "木瓜牛奶": "dairy", "火龍果（紅肉）": "fruit", "小番茄": "fruit",
    "烤雞（去骨）": "meat_fat", "烤雞翅": "meat_fat", "貢丸": "meat_fat",
    "雞腿（帶皮，水煮）": "meat_fat", "雞腿（帶皮，烤／煎）": "meat_fat", "雞胸（帶皮，烤／煎）": "meat_fat",
    "豬肚（水煮）": "meat_lean", "牛肚（水煮）": "meat_lean",
    "雞蛋豆腐": "soy", "麵腸": "soy",
    "虱目魚肚（煎／烤）": "seafood", "黃線狹鱈（炸，裹麵包粉）": "seafood", "炸白肉魚排": "seafood",
    "茄子（炸，裹粉）": "veg", "牛蒡（煮）": "veg", "金平牛蒡": "veg", "地瓜葉（燙）": "veg", "玉米筍（燙）": "veg",
    "煎餃（日式）": "starch", "春捲（炸）": "starch", "大阪燒": "starch", "燕麥片（煮）": "starch",
    "糖醋肉（含配菜）": "mixed", "燴什錦／八寶菜": "mixed", "漢堡排": "meat_fat",
    "雞肉咖哩（醬料部分）": "mixed", "豬肉咖哩（醬料部分）": "mixed", "親子丼料（不含飯）": "mixed", "牛丼料（不含飯）": "mixed",
    "馬鈴薯燉肉": "mixed", "燕麥奶（無糖）": "drink", "乳清蛋白粉（原味）": "dairy"
}

def group_of(n, src_code):
    if n in GROUP_FIX: return GROUP_FIX[n]
    if n in TOPPINGS: return 'topping'
    if re.search(r'飯|麵|粉|粥|粽|米糕|吐司|麵包|饅頭|花捲|餅|馬鈴薯|地瓜(?!葉)|芋頭|玉米(?!筍)|南瓜|可頌|餐包|蛋糕|鬆餅|洋芋片|薯條|飯糰|包|水餃|鍋貼|餛飩|燒賣|蛋塔|甜甜圈', n): return 'starch'
    if re.search(r'蛋', n): return 'egg'
    if re.search(r'豆腐|豆干|豆皮|豆漿|素肉|麵腸|麵筋|豆花|毛豆', n): return 'soy'
    if re.search(r'五花|里肌（帶脂|絞肉|腳|腸|肚|牛肩（帶脂|牛菲力|熱狗|叉燒|肉鬆|肉乾|醬肘子|鵝|鴨|茶鵝', n): return 'meat_fat'
    if re.search(r'雞|豬|牛|羊|肉', n): return 'meat_lean'
    if re.search(r'魚|鮭|鱈|鯛|鯖|鰆|秋刀|蝦|蟹|蛤|蜆|牡蠣|干貝|魷|章魚', n): return 'seafood'
    if re.search(r'茶|咖啡|可樂|飲料|汁|冬瓜|米漿|拿鐵', n): return 'drink'
    if re.search(r'奶|乳|優格|起司', n): return 'dairy'
    if re.search(r'果|蕉|梨|瓜|莓|橘|柳橙|芭樂|葡萄|鳳梨|芒果|荔枝|龍眼|釋迦|蓮霧|棗|桃|櫻桃|酪梨|文旦|楊桃|木瓜', n) and src_code[:1] == 'D': return 'fruit'
    if re.search(r'果|仁|瓜子|夏威夷|花生|腰果', n): return 'nut'
    return 'veg'

ALIAS = {'雞胸（去皮，水煮）': ['水煮雞胸', '水煮雞胸肉', '水煮雞胸肉片', '水煮雞胸片', '清蒸雞胸', '清蒸雞胸肉', '舒肥雞胸', '舒肥雞胸肉', '舒肥雞胸肉片'],
         '鮪魚罐頭（水煮，瀝乾）': ['水煮鮪魚', '水浸鮪魚', '水煮鮪魚肉', '水浸鮪魚肉', '水煮鮪魚罐頭', '鮪魚罐頭（水煮）'],
         '白飯': ['米飯', '蓬萊米飯', '白米飯'], '糙米飯': ['五穀飯'], '紫米飯': ['黑糯米飯', '黑米飯'], '茶葉蛋': [], '可樂': ['可口可樂'],
         '油麵／拉麵（煮）': ['油麵', '拉麵麵條', '陽春麵麵條'], '烏龍麵（煮）': ['烏龍麵'], '冬粉（煮）': ['冬粉'],
         '義大利麵（煮）': ['義大利麵', '義麵'], '米粉（煮）': ['米粉', '炊粉', '水煮米粉', '燙米粉'], '麵線（煮）': ['麵線', '白麵線', '水煮麵線'],
         '高麗菜（炒）': ['炒高麗菜', '清炒高麗菜'], '水煮蛋': ['白煮蛋'], '溫泉蛋': ['溏心蛋', '半熟蛋'], '薯條': ['炸薯條'],
         '沙拉醬（美乃滋）': ['美乃滋', '沙拉醬'], '芝麻醬（麻醬）': ['麻醬', '芝麻醬'], '香油（白芝麻油）': ['香油', '麻油'],
         '辣油（紅辣椒油）': ['辣油'], '人造奶油（乳瑪琳）': ['乳瑪琳', '人造奶油'], '麵筋（油炸）': ['麵筋', '油麵筋'],
         '油豆腐': ['炸豆腐'], '炸豆皮': ['炸豆包', '豆包'], '豆腐皮': ['滷豆皮', '濕豆皮', '生豆皮', '滷豆包', '濕豆包', '生豆包']}
# Everyday Taiwanese names the model writes without a foodKey (v14/v15); findFoodFor also matches them.
for _k, _v in {
    "蔥油餅": ["蔥抓餅"], "原味蛋餅": ["蛋餅"], "白吐司": ["烤白吐司", "烤吐司", "吐司", "白吐司片", "烤白吐司片"],
    "全麥吐司": ["烤全麥吐司"], "水餃（高麗菜，熟）": ["水餃", "高麗菜水餃", "水煮水餃"], "豬血糕": ["米血", "米血糕"],
    "豆干": ["豆乾"], "五香豆干": ["五香豆乾"], "黑豆干": ["黑豆乾"], "豆干絲": ["豆乾絲"],
    "肉乾（豬肉片）": ["肉干（豬肉片）", "豬肉乾"], "花魚一夜干（烤）": ["花魚一夜乾（烤）"],
    "貢丸": ["豬肉貢丸"], "荷包蛋（加油 1 小匙）": ["荷包蛋", "煎荷包蛋"], "荷包蛋（不加油）": ["乾煎荷包蛋", "無油荷包蛋"],
    "豆漿（含糖）": ["含糖豆漿", "甜豆漿"], "豆漿（無糖）": ["無糖豆漿"], "黑豆漿（無糖）": ["無糖黑豆漿", "黑豆漿", "無加糖黑豆漿"],
    "優格（全脂，原味）": ["原味優格"], "優格（原味，無糖）": ["無糖優格", "無糖全脂優格", "原味無糖優格", "無糖原味優格"],
    "希臘優格（無糖）": ["希臘優格", "無糖希臘優格", "原味希臘優格"], "燕麥奶（無糖）": ["無糖燕麥奶", "燕麥奶", "原味燕麥奶"],
    "乳清蛋白粉（原味）": ["乳清", "乳清蛋白", "乳清蛋白粉", "蛋白粉"],
    "拿鐵（無糖）": ["無糖拿鐵", "無糖拿鐵咖啡"], "美式咖啡（無糖）": ["美式咖啡", "黑咖啡", "無糖美式", "無糖美式咖啡"],
    "紅茶（無糖）": ["無糖紅茶"], "綠茶（無糖）": ["無糖綠茶", "無糖綠"],
    "珍珠奶茶（全糖）": ["全糖珍珠奶茶", "全糖珍奶"], "珍珠奶茶（半糖）": ["半糖珍珠奶茶", "半糖珍奶"], "珍珠奶茶（微糖）": ["微糖珍珠奶茶", "微糖珍奶"],
    "奇異果": ["黃金奇異果", "綠奇異果"], "小番茄": ["聖女小番茄", "聖女番茄", "小蕃茄"],
    "地瓜（烤，去皮）": ["烤地瓜", "烤番薯", "烤黃地瓜"], "地瓜（蒸）": ["蒸地瓜", "蒸番薯", "水煮地瓜"],
    "燕麥片（煮）": ["燕麥粥", "水煮燕麥", "煮燕麥"], "玉米（煮）": ["水煮玉米", "玉米粒", "水煮甜玉米"],
    "毛豆（煮）": ["毛豆", "水煮毛豆", "毛豆仁"],
    "雞腿（去皮，水煮）": ["去皮水煮雞腿", "水煮去皮雞腿"], "雞腿（去皮，烤／煎）": ["去皮烤雞腿", "去皮煎雞腿"],
    "真鱈（烤）": ["鱈魚", "清蒸鱈魚", "烤鱈魚", "煎鱈魚"],
    "大西洋鮭魚（烤／煎）": ["鮭魚", "煎鮭魚", "烤鮭魚", "鮭魚排", "乾煎鮭魚", "香煎鮭魚", "大西洋鮭魚"],
    "虱目魚肚（煎／烤）": ["虱目魚", "虱目魚肚", "乾煎虱目魚肚", "煎虱目魚肚", "烤虱目魚肚"],
    "吳郭魚（蒸／烤）": ["吳郭魚", "台灣鯛", "鯛魚", "鯛魚片", "清蒸吳郭魚", "清蒸鯛魚", "烤鯛魚"],
    "高麗菜（燙）": ["燙高麗菜", "川燙高麗菜", "水煮高麗菜", "汆燙高麗菜"],
    "青江菜（燙）": ["燙青江菜", "川燙青江菜", "水煮青江菜"], "青江菜（炒）": ["炒青江菜", "清炒青江菜"],
    "菠菜（燙）": ["燙菠菜", "川燙菠菜", "水煮菠菜"], "菠菜（炒）": ["炒菠菜", "清炒菠菜"],
    "空心菜（燙）": ["燙空心菜", "川燙空心菜", "水煮空心菜"],
    "綠花椰（燙）": ["燙花椰菜", "燙綠花椰", "水煮花椰菜", "水煮綠花椰", "燙青花菜"],
    "綠花椰（炒）": ["炒花椰菜", "炒綠花椰", "清炒花椰菜", "炒青花菜"],
    "地瓜葉（燙）": ["番薯葉", "燙地瓜葉", "川燙地瓜葉", "水煮地瓜葉", "燙番薯葉"],
    "玉米筍（燙）": ["玉米筍", "燙玉米筍", "川燙玉米筍", "水煮玉米筍"],
    "小黃瓜（生）": ["小黃瓜", "花胡瓜"], "韓式泡菜": ["泡菜", "韓國泡菜"],
    "海帶芽（燙）": ["海帶芽", "裙帶菜", "燙海帶芽"], "海帶（滷）": ["海帶", "海帶結", "滷海帶"]
}.items():
    ALIAS[_k] = list(dict.fromkeys(ALIAS.get(_k, []) + _v))

rows = []
for x in d:
    n = x['n']
    prepared = (x['s'] == 'TW' and x['code'][0] in 'RQ') or (x['s'] == 'JP' and x['code'].startswith('18'))
    if n in TOPPINGS:
        method, as_cooked = 'none', False
    elif n in DRY_COOKED or n in PLAIN_BASES:
        method, as_cooked = 'none', False
    elif FRIED.search(n):
        method, as_cooked = 'deepfry', True
    elif PANFRY.search(n):
        method, as_cooked = 'panfry', True
    elif STIRFRY.search(n):
        method, as_cooked = 'stirfry', True
    else:
        method, as_cooked = 'none', prepared
    if n in ('豆漿（含糖）', '米漿', '鹹豆漿（含油條）'): method, as_cooked = 'none', True
    # Simmered / dressed prepared dishes: finished, not stir-fried, so a plain vote must not drop the row.
    if n in STEWED: method, as_cooked = 'none', True
    # Oil-included finished products that are not fried in the pan by the eater: treat as products, not as a method row.
    if method == 'deepfry' and re.search(r'油豆腐|炸豆皮|麵筋|洋芋片|油條|甜甜圈', n): method = 'none'
    prefried = None
    if as_cooked and method == 'none':
        prefried = n in PREFRIED
    src = {'TW': 'TFND', 'JP': 'MEXT', 'US': 'USDA', 'HPA': 'HPA'}[x['s']]
    tw_prefix = f"衛福部食品營養成分資料庫（{x['note']}）" if x.get('note') else '衛福部食品營養成分資料庫'
    us_prefix = 'USDA FoodData Central Foundation Foods' if x['code'].startswith('FDC ') else 'USDA FoodData Central SR Legacy'
    src_name = {'TW': f"{tw_prefix} {x['code']}", 'JP': f"日本食品標準成分表（八訂）{x['code']}",
                'US': f"{us_prefix} {x['code']}", 'HPA': f"衛生福利部國民健康署 {x['code']}"}[x['s']]
    row = dict(id=x['id'], key=n, aliases=ALIAS.get(n, []), p=x['p'], c=x['c'], f=x['f'], asCooked=as_cooked, rowMethod=method,
               group=group_of(n, x['code']), src=src, srcName=src_name)
    if prefried is not None: row['prefried'] = prefried
    if n in INCLUDES: row['includes'] = INCLUDES[n]
    rows.append(row)

# pairKey: the same food (key without its （…） suffix) measured another way; a plain row pairs with the first cooked
# one and every cooked row with the plain one.
base = lambda k: re.sub(r'（[^）]*）$', '', k)
by_base = {}
for r in rows: by_base.setdefault(base(r['key']), []).append(r)
for group in by_base.values():
    if len(group) < 2: continue
    plain = next((r for r in group if not r['asCooked']), None)
    cooked = [r for r in group if r['asCooked'] and r['rowMethod'] != 'none']
    for r in cooked:
        if plain: r['pairKey'] = plain['key']
    if plain and cooked: plain['pairKey'] = cooked[0]['key']

SRC_PFX = [
    '衛福部食品營養成分資料庫 ',
    '日本食品標準成分表（八訂）',
    'USDA FoodData Central SR Legacy ',
    'USDA FoodData Central Foundation Foods ',
    '衛生福利部國民健康署 ',
    '衛福部食品營養成分資料庫（',
]
SRCS = ['TFND', 'MEXT', 'USDA', 'HPA']
METHODS = ['none', 'stirfry', 'panfry', 'deepfry']
GROUPS = ['starch', 'veg', 'meat_lean', 'meat_fat', 'seafood', 'egg', 'soy', 'dairy', 'fruit', 'nut', 'drink', 'topping', 'mixed']

def encode_src_name(sn):
    for i, pfx in enumerate(SRC_PFX):
        if sn.startswith(pfx):
            return [i, sn[len(pfx):]]
    return sn

def encode_row(r):
    al = '|'.join(r['aliases'])
    assert all('|' not in a for a in r['aliases']), f"alias contains '|': {r['key']}"
    fl = (1 if r['asCooked'] else 0) | (METHODS.index(r['rowMethod']) << 1)
    if 'prefried' in r:
        fl |= 8 if r['prefried'] else 16
    t = [r['id'], r['key'], al or 0, r['p'], r['c'], r['f'], fl,
         GROUPS.index(r['group']), SRCS.index(r['src']), encode_src_name(r['srcName'])]
    pk = r.get('pairKey', 0)
    inc = r.get('includes', 0)
    if inc:
        t.extend([pk, inc])
    elif pk:
        t.append(pk)
    return t

body = ',\n'.join('  ' + json.dumps(encode_row(r), ensure_ascii=False, separators=(',', ':')) for r in rows)
head = pathlib.Path('js/foods.js').read_text().split('const FOOD_TABLE')[0]
head = re.sub(r' \* Values are per 100 g of the edible part AS SERVED\.[\s\S]*?do not hand-edit values\.\n',
              ' * Values are per 100 g of the edible part AS SERVED.\n'
              ' *  - asCooked: true  → the measured value already contains its cooking/frying oil; rowMethod says from what\n'
              ' *    (stirfry / deepfry / panfry), or none for finished products (prefried: bought fried or oily).\n'
              ' *  - asCooked: false → a plain base; the app adds oil from the final cooking method (js/fat.js).\n'
              ' *  - pairKey: the same food cooked another way; group: food group for the plausibility check;\n'
              ' *    includes: toppings a whole-dish row already contains.\n'
              ' * Generated by tools/gen_foods.py from TFND (衛福部), MEXT 八訂, USDA and HPA data — do not hand-edit values.\n', head)
hydrator = (
    'const FOOD_TABLE = (() => {\n'
    f'  const P = {json.dumps(SRC_PFX, ensure_ascii=False, separators=(",", ":"))};\n'
    f'  const S = {json.dumps(SRCS, separators=(",", ":"))};\n'
    f'  const M = {json.dumps(METHODS, separators=(",", ":"))};\n'
    f'  const G = {json.dumps(GROUPS, separators=(",", ":"))};\n'
    '  const R = [\n' + body + '\n  ];\n'
    '  return R.map(([id, key, al, p, c, f, fl, g, s, sn, pk, inc]) => {\n'
    '    const o = { id, key, aliases: al ? al.split(\'|\') : [], p, c, f, asCooked: Boolean(fl & 1),\n'
    '      rowMethod: M[(fl >> 1) & 3], group: G[g], src: S[s], srcName: Array.isArray(sn) ? P[sn[0]] + sn[1] : sn };\n'
    '    if (fl & 8) o.prefried = true;\n'
    '    else if (fl & 16) o.prefried = false;\n'
    '    if (inc) o.includes = inc;\n'
    '    if (pk) o.pairKey = pk;\n'
    '    return o;\n'
    '  });\n'
    '})();\n'
)
pathlib.Path('js/foods.js').write_text(head + hydrator)
print(len(rows), 'asCooked', sum(r['asCooked'] for r in rows), 'pairs', sum('pairKey' in r for r in rows))
