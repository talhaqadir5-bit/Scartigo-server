#!/usr/bin/env python3
"""
Builds db/seed-data/products.json from Open Food Facts / Open Beauty Facts / Open Products Facts exports.

Source data (open data, ODbL licence, https://world.openfoodfacts.org/data):
  https://openfoodfacts-ds.s3.eu-west-3.amazonaws.com/en.openfoodfacts.org.products.csv.gz
  https://openfoodfacts-ds.s3.eu-west-3.amazonaws.com/en.openbeautyfacts.org.products.csv.gz
  https://openfoodfacts-ds.s3.eu-west-3.amazonaws.com/en.openproductsfacts.org.products.csv.gz

Usage: python3 build_catalog.py <dir-with-filtered-jsonl> <out.json>
The *.jsonl inputs are produced by streaming the CSVs and keeping products sold in Pakistan / the region
that have a name and a front photo (see README "Catalogue data").

Real data: name, brand, barcode, ingredients, allergens, labels, quantity, nutrition, photo.
Estimated data (Open Food Facts has no prices): PKR price, discount and stock. Review them in the admin dashboard.
"""
import json, re, sys, hashlib, os

src, out = sys.argv[1], sys.argv[2]

CATS = {
    'beverages':     ['beverage', 'drink', 'soda', 'juice', 'nectar', 'tea', 'coffee', 'water', 'cola', 'syrup', 'lassi', 'squash', 'energy'],
    'frozen':        ['frozen', 'ice cream', 'ice-cream', 'nugget', 'samosa', 'paratha', 'kebab', 'chicken', 'sausage', 'burger', 'fries', 'spring roll', 'meat'],
    'dairy':         ['dairy', 'milk', 'yogurt', 'yoghurt', 'cheese', 'butter', 'cream', 'dahi', 'raita', 'egg', 'ghee', 'whitener'],
    'bakery':        ['bread', 'biscuit', 'cookie', 'cake', 'rusk', 'bun', 'wafer', 'bakery', 'croissant', 'pastr', 'cracker'],
    'snacks':        ['snack', 'crisp', 'chip', 'confectioner', 'chocolate', 'candy', 'candies', 'sweet', 'nimko', 'popcorn', 'nut', 'bar', 'gum', 'jelly', 'toffee', 'puff'],
    'grocery':       ['rice', 'flour', 'atta', 'oil', 'spice', 'masala', 'sauce', 'ketchup', 'mayonnaise', 'noodle', 'pasta', 'macaroni', 'honey', 'jam', 'spread',
                      'pickle', 'sugar', 'salt', 'cereal', 'oat', 'lentil', 'dal', 'pulse', 'bean', 'vinegar', 'condiment', 'seasoning', 'soup', 'dessert mix',
                      'custard', 'jelly crystal', 'vermicelli', 'chutney', 'paste', 'grocer', 'cornflakes', 'peanut butter', 'date'],
}
EXCLUDE = ['tobacco', 'cigarette', 'alcohol', 'beer', 'wine', 'pork', 'baby formula', 'infant']
COLOURS = {'beverages': '#FF9E20', 'snacks': '#D8F581', 'dairy': '#7FD1E8', 'bakery': '#E7B27A', 'grocery': '#8BC48A',
           'personal_care': '#B79CFF', 'household': '#5FB3A5', 'frozen': '#9EC9FF'}
# rough PKR price per 100 g/ml (or per piece) and floor/ceiling, by category
PRICE = {'beverages': (28, 60, 1200), 'snacks': (95, 30, 2500), 'dairy': (70, 60, 3500), 'bakery': (75, 40, 1800),
         'grocery': (70, 60, 5000), 'personal_care': (160, 90, 4500), 'household': (55, 80, 4000), 'frozen': (140, 250, 3800)}


KW_PRICE = [('coffee', 900), ('nescafe', 900), ('green tea', 450), ('tea', 260), ('chocolate', 420), ('honey', 360), ('saffron', 9000),
            ('olive oil', 320), ('oil', 75), ('ghee', 110), ('basmati', 55), ('rice', 45), ('flour', 20), ('atta', 18), ('sugar', 22),
            ('milk powder', 260), ('milk', 32), ('juice', 38), ('nectar', 38), ('cola', 20), ('soda', 20), ('water', 9), ('energy', 110),
            ('biscuit', 110), ('cookie', 140), ('wafer', 150), ('crisps', 190), ('chips', 190), ('nuts', 450), ('protein bar', 400), ('bar', 300), ('kefir', 70), ('mascarpone', 300), ('cream cheese', 300), ('almond', 600), ('ketchup', 60),
            ('spice', 320), ('masala', 320), ('noodle', 95), ('pasta', 80), ('cheese', 360), ('butter', 290), ('yogurt', 50), ('yoghurt', 50),
            ('ice cream', 120), ('nugget', 175), ('paratha', 70), ('cereal', 170), ('muesli', 170), ('oats', 120), ('mayonnaise', 120), ('jam', 120),
            ('cake', 150), ('bread', 45), ('shampoo', 140), ('soap', 120), ('toothpaste', 150), ('deodorant', 450), ('detergent', 55), ('candy', 260)]


def h(s, salt=''):
    return int(hashlib.sha256((salt + s).encode()).hexdigest()[:12], 16)


def rnd(code, salt, lo, hi):
    return lo + h(code, salt) % (hi - lo + 1)


def tidy(s):
    s = re.sub(r'\s+', ' ', (s or '').replace('_', ' ')).strip(' ,.-')
    return s


def brand_of(r):
    b = (r.get('brands_en') or r.get('brands') or '').split(',')[0].strip()
    if not b:
        return ''
    if b.islower() or '-' in b and ' ' not in b:
        b = ' '.join(w.capitalize() for w in re.split(r'[-\s]+', b) if w)
    b = b.replace("K N S", "K&N's")
    b = re.sub(r"(\w) S\b", r"\1's", b)
    return tidy(b)[:60]


FOREIGN = re.compile(r'[^\x00-\x7F\u00e9\u00e8\u00e4\u00f6\u00fc\u2019\u00ae\u2122]')
FOREIGN_WORDS = re.compile(r"(?i)(\bd'|\bl'|\bcolle\b|\bvaisselle\b)|\b(et|de|du|des|und|mit|sucre|lait|eau|farine|zucker|wasser|huile|leche|azucar|aceite|harina|con|avec|sel|fraises|jus|agua|olio|latte|zout|suiker|melk)\b")
SKIP_BRANDS = {'tesco', "sainsbury's", 'asda', 'morrisons', 'aldi', 'lidl', 'waitrose', 'co-op', 'auchan', 'marks & spencer', 'm&s', 'iceland', 'kirkland signature', 'great value', 'pacy sur eure'}


def english(s):
    return not FOREIGN.search(s or '') and len(FOREIGN_WORDS.findall(s or '')) == 0


def name_of(r, brand):
    n = re.sub(r'^\d{5,}\s+', '', tidy(r['product_name']))   # leading internal SKU codes
    if not english(n) or any(brand.lower().startswith(b) for b in SKIP_BRANDS):
        return ''
    if n.isupper() and len(n) > 4:
        n = n.title()
    n = n[0].upper() + n[1:] if n else n
    letters = re.sub(r'[^A-Za-z]', '', n)
    if len(letters) < 4 or not re.search(r'[aeiouAEIOU]', n) or brand.lower() in ('no', 'na', 'none', 'unknown', 'tsdt'):
        return ''
    return n[:100]


NAME_RULES = [
    ('frozen', r'\b(nuggets?|kabab|kebab|seekh|samosa|paratha|patties|haleem|croquettes?|spring rolls?|fries|ice cream|frozen)\b'),
    ('snacks', r"\b(lay'?s|cadbury|dairy milk|kit ?kat|snickers|m&m'?s|mars|bounty|twix|galaxy|toblerone|ferrero|chews|chips|crisps|puffs?|nimko|popcorn|chocolates?|candy|candies|gum|toffee|lollipop|jelly|pringles|doritos|cheetos|kurkure|nachos|bars?)\b"),
    ('bakery', r'\b(biscuits?|cookies?|wafers?|cakes?|rusk|bread|buns?|croissants?|muffins?|crackers?|cupcakes?)\b'),
    ('beverages', r'\b(juice|nectar|drink|cola|soda|water|tea|coffee|nescafe|squash|sharbat|rooh afza|lassi|milkshake|energy drink|monster|red bull|sting)\b'),
    ('grocery', r'\b(paste|masala|spices?|sauce|ketchup|mayonnaise|vinegar|oil|ghee|rice|flour|atta|honey|pickle|achar|jam|spread|peanut butter|nutella|noodles?|pasta|macaroni|vermicelli|daal|dal|lentils?|salt|sugar|dates|oats|cornflakes|cereal|custard|soup)\b'),
    ('dairy', r'\b(milk|yogh?urt|dahi|cheese|butter|cream|raita|labneh|eggs?)\b'),
]
NOT_MART = re.compile(r'(?i)\b(stout|lager|beer|wine|whisky|vodka|brewery|guinness|strepsils|vaporub|inhaler|winston|marlboro|dunhill|gold leaf|cigarettes?|vape|tobacco|supplement|mcg|antacid|tablets?|capsules?|softgels?|omega|vitamin [a-z0-9]+ \d|creatine|whey|pre-?workout|ointment|pain relief|rinomicine|nicotine|velo)')


def category_of(r, kind):
    if NOT_MART.search(r['product_name'] + ' ' + r.get('categories_en', '')):
        return None
    if kind == 'beauty':
        return 'personal_care'
    if kind == 'products':
        text = (r.get('categories_en', '') + ' ' + r['product_name']).lower()
        for slug, pat in NAME_RULES:
            if re.search(pat, r['product_name'].lower()):
                return slug
        if any(k in text for k in ['soap', 'shampoo', 'tooth', 'lotion', 'deodorant', 'razor', 'cosmetic', 'hair', 'skin']):
            return 'personal_care'
        return 'household'
    umbrella = {'plant-based foods and beverages', 'plant-based foods', 'beverages and beverages preparations', 'groceries', 'en:groceries', 'foods', 'meals'}
    cats = [c.strip().lower() for c in (r.get('categories_en', '') + ',' + r.get('main_category_en', '')).split(',') if c.strip()]
    cats = [c for c in cats if c not in umbrella]
    text = ' | '.join(cats)
    name = r['product_name'].lower()
    if any(k in text or k in name for k in EXCLUDE):
        return None
    if any(k in text for k in ['soap', 'shampoo', 'toothpaste', 'open beauty facts', 'cosmetic']):
        return 'personal_care'
    if any(k in text for k in ['detergent', 'cleaning', 'dishwash']):
        return 'household'
    for slug, pat in NAME_RULES:          # the product name is the most reliable signal
        if re.search(pat, name + ' ' + brand_of(r).lower()):
            return slug
    for c in reversed(cats):     # the last category in Open Food Facts is the most specific one
        for slug in ['frozen', 'beverages', 'snacks', 'bakery', 'dairy', 'grocery']:
            if any(re.search(r'\b' + re.escape(k), c) for k in CATS[slug]):
                return slug
    for slug in ['beverages', 'dairy', 'frozen', 'bakery', 'snacks', 'grocery']:
        if any(re.search(r'\b' + re.escape(k), name) for k in CATS[slug]):
            return slug
    return None


def qty_of(q):
    q = (q or '').lower().replace(',', '.')
    m = re.search(r'(\d+(?:\.\d+)?)\s*(kg|g|gm|gram|grams|mg|l|ltr|litre|liter|ml|cl|pcs|pieces|pack|x)\b', q)
    if not m:
        return None, tidy(q)[:30] or None
    v, u = float(m.group(1)), m.group(2)
    base = {'kg': 1000, 'g': 1, 'gm': 1, 'gram': 1, 'grams': 1, 'mg': 0.001, 'l': 1000, 'ltr': 1000, 'litre': 1000, 'liter': 1000, 'ml': 1, 'cl': 10}.get(u)
    label = tidy(q)[:30]
    return (v * base if base else None), label


def ingredients_of(t):
    if not english(t):
        return []
    t = re.sub(r'(?i)^ingredients?\s*[:\-]\s*', '', tidy(t))
    if not t or len(t) < 3:
        return []
    parts, depth, cur = [], 0, ''
    for ch in t:
        if ch in '([':
            depth += 1
        elif ch in ')]':
            depth = max(0, depth - 1)
        if ch in ',;' and depth == 0:
            parts.append(cur); cur = ''
        else:
            cur += ch
    parts.append(cur)
    out = []
    for p in parts:
        p = tidy(p).strip('.*_ ')
        if 1 < len(p) <= 80 and not p.lower().startswith(('may contain', 'contains', 'allergen')):
            out.append(p[0].upper() + p[1:])
    return out[:25]


def tags(s):
    return [tidy(x)[:40] for x in (s or '').split(',') if tidy(x) and not tidy(x).startswith('en:')][:10]


def num(v):
    try:
        f = float(v)
        return round(f, 2) if f == f and f >= 0 else None
    except (TypeError, ValueError):
        return None


def describe(r, name, brand, cat_name, unit, labels):
    bits = []
    generic = tidy(r.get('generic_name'))
    if generic and (not english(generic) or not re.fullmatch(r"[A-Za-z0-9 ,.%&'()/+-]+", generic)):
        generic = ''
    cats = [c for c in tags(r.get('categories_en')) if c.lower() not in ('plant-based foods and beverages', 'plant-based foods', 'beverages and beverages preparations') and not re.match(r'^[a-z]{2}:', c)]
    lead = generic or (cats[-1] if cats else cat_name)
    bits.append(f"{name} by {brand}" + (f" ({unit})" if unit else '') + f" — {lead.lower() if lead else cat_name.lower()}.")
    if labels:
        bits.append('Labels: ' + ', '.join(labels[:4]) + '.')
    ns = (r.get('nutriscore_grade') or '').lower()
    if ns in 'abcde' and len(ns) == 1:
        bits.append(f"Nutri-Score {ns.upper()}.")
    bits.append('Scan it in-store with the Scartigo app to add it to your cart.')
    return ' '.join(bits)[:1000]


CAT_NAMES = {'beverages': 'Beverages', 'snacks': 'Snacks', 'dairy': 'Dairy', 'bakery': 'Bakery', 'grocery': 'Grocery',
             'personal_care': 'Personal Care', 'household': 'Household', 'frozen': 'Frozen'}

seen, products = set(), []
for fname, kind in [('pk.jsonl', 'food'), ('openbeautyfacts.jsonl', 'beauty'), ('openproductsfacts.jsonl', 'products'), ('global.jsonl', 'food')]:
    path = os.path.join(src, fname)
    if not os.path.exists(path):
        continue
    for line in open(path):
        r = json.loads(line)
        code = r['code'].strip()
        if code in seen:
            continue
        brand = brand_of(r)
        name = name_of(r, brand)
        if not brand or not name:
            continue
        cat = category_of(r, kind)
        if not cat:
            continue
        grams, unit = qty_of(r.get('quantity'))
        if not grams:
            g2, u2 = qty_of(name)
            if g2:
                grams, unit = g2, u2
        per100, lo, hi = PRICE[cat]
        text = (name + ' ' + r.get('categories_en', '')).lower()
        for kw, rate in KW_PRICE:
            if kw in text:
                per100 = rate; break
        if grams:
            price = per100 * (grams / 100) ** 0.82
        else:
            price = per100 * rnd(code, 'u', 8, 16) / 10
        if not code.startswith('896'):
            price *= 1.6          # imported goods cost more in Pakistan
        price = max(lo, min(hi, price)) * (0.85 + rnd(code, 'p', 0, 30) / 100)
        price = round(price / 10) * 10 if price >= 100 else round(price / 5) * 5
        disc = [0, 0, 0, 0, 0, 0, 5, 8, 10, 12, 15, 20][rnd(code, 'd', 0, 11)]
        stock = rnd(code, 's', 0, 8) if rnd(code, 'o', 0, 14) == 0 else rnd(code, 's2', 20, 240)
        labels = [l for l in tags(r.get('labels_en')) if not re.match(r'^[a-z]{2}:', l)]
        nutrition = {k: num(r.get(src_k)) for k, src_k in [('energyKcal', 'energy-kcal_100g'), ('fat', 'fat_100g'), ('sugars', 'sugars_100g'),
                     ('proteins', 'proteins_100g'), ('salt', 'salt_100g'), ('carbohydrates', 'carbohydrates_100g'), ('fiber', 'fiber_100g')] if num(r.get(src_k)) is not None}
        image = r['image_url'] if r['image_url'].startswith('https://') else ''
        if not image:
            continue
        seen.add(code)
        products.append({
            'barcode': code, 'name': name, 'brand': brand, 'category': cat,
            'description': describe(r, name, brand, CAT_NAMES[cat], unit, labels),
            'ingredients': ingredients_of(r.get('ingredients_text')),
            'allergens': tags(r.get('allergens_en')), 'labels': labels, 'unit': unit,
            'price': price, 'discountPercentage': disc, 'image': image,
            'stock': stock, 'lowStockThreshold': 15,
            'nutrition': nutrition, 'nutriscore': (r.get('nutriscore_grade') or '')[:1] if (r.get('nutriscore_grade') or '')[:1] in ('a','b','c','d','e') else None,
            'novaGroup': int(r['nova_group']) if (r.get('nova_group') or '').isdigit() else None,
            'source': {'food': 'openfoodfacts', 'beauty': 'openbeautyfacts', 'products': 'openproductsfacts'}[kind],
        })

json.dump({'categories': [{'slug': s, 'name': CAT_NAMES[s], 'color': COLOURS[s]} for s in CAT_NAMES], 'products': products},
          open(out, 'w'), ensure_ascii=False, indent=0)
from collections import Counter
print(len(products), Counter(p['category'] for p in products))
