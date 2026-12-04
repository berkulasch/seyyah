"""Builds sehir10/cities.json from Natural Earth populated places.

Usage:  python3 tools/build_cities.py path/to/ne_10m_populated_places.geojson

Rules
- Türkiye: exactly the 81 provincial centres (il merkezleri), listed below
  (Natural Earth's Turkish data is outdated: it misses ~11 provinces and
  includes districts such as Lüleburgaz).
- Elsewhere: national capitals, regional capitals (state / region / province
  seats) with 50k+ people, and any other city with 300k+ people.
- Names are shown in Turkish (NAME_TR); where none exists, the Latin local name or English.

Output rows: [id, turkish name, english, local name, iso2, adm0, lat, lon, population]
"""
import json
import sys
import unicodedata
from pathlib import Path

# ── Türkiye: 81 il merkezi (ad, enlem, boylam, yaklaşık nüfus) ──
TURKIYE = [
    ("Adana", 37.00, 35.32, 1800000), ("Adıyaman", 37.76, 38.28, 270000), ("Afyonkarahisar", 38.76, 30.54, 250000),
    ("Ağrı", 39.72, 43.05, 100000), ("Aksaray", 38.37, 34.03, 230000), ("Amasya", 40.65, 35.83, 110000),
    ("Ankara", 39.93, 32.86, 5800000), ("Antalya", 36.90, 30.71, 1300000), ("Ardahan", 41.11, 42.70, 20000),
    ("Artvin", 41.18, 41.82, 25000), ("Aydın", 37.85, 27.85, 280000), ("Balıkesir", 39.65, 27.88, 340000),
    ("Bartın", 41.63, 32.34, 60000), ("Batman", 37.88, 41.13, 450000), ("Bayburt", 40.26, 40.23, 35000),
    ("Bilecik", 40.14, 29.98, 70000), ("Bingöl", 38.88, 40.50, 120000), ("Bitlis", 38.40, 42.11, 50000),
    ("Bolu", 40.74, 31.61, 150000), ("Burdur", 37.72, 30.29, 80000), ("Bursa", 40.19, 29.06, 2000000),
    ("Çanakkale", 40.15, 26.41, 140000), ("Çankırı", 40.60, 33.61, 90000), ("Çorum", 40.55, 34.95, 250000),
    ("Denizli", 37.78, 29.09, 650000), ("Diyarbakır", 37.91, 40.24, 1000000), ("Düzce", 40.84, 31.16, 150000),
    ("Edirne", 41.68, 26.56, 180000), ("Elazığ", 38.67, 39.22, 420000), ("Erzincan", 39.75, 39.49, 110000),
    ("Erzurum", 39.90, 41.27, 400000), ("Eskişehir", 39.78, 30.52, 800000), ("Gaziantep", 37.07, 37.38, 1800000),
    ("Giresun", 40.91, 38.39, 120000), ("Gümüşhane", 40.46, 39.48, 40000), ("Hakkari", 37.58, 43.74, 60000),
    ("Hatay", 36.20, 36.16, 400000), ("Iğdır", 39.92, 44.04, 90000), ("Isparta", 37.76, 30.55, 230000),
    ("İstanbul", 41.01, 28.98, 15600000), ("İzmir", 38.42, 27.14, 4400000), ("Kahramanmaraş", 37.58, 36.94, 550000),
    ("Karabük", 41.20, 32.63, 130000), ("Karaman", 37.18, 33.22, 150000), ("Kars", 40.60, 43.10, 80000),
    ("Kastamonu", 41.38, 33.78, 120000), ("Kayseri", 38.73, 35.49, 1200000), ("Kilis", 36.72, 37.12, 90000),
    ("Kırıkkale", 39.85, 33.51, 200000), ("Kırklareli", 41.73, 27.22, 80000), ("Kırşehir", 39.15, 34.16, 130000),
    ("Kocaeli", 40.77, 29.92, 1900000), ("Konya", 37.87, 32.48, 1300000), ("Kütahya", 39.42, 29.98, 250000),
    ("Malatya", 38.35, 38.31, 500000), ("Manisa", 38.61, 27.43, 400000), ("Mardin", 37.31, 40.74, 130000),
    ("Mersin", 36.80, 34.63, 1100000), ("Muğla", 37.22, 28.36, 100000), ("Muş", 38.74, 41.49, 110000),
    ("Nevşehir", 38.62, 34.71, 120000), ("Niğde", 37.97, 34.68, 160000), ("Ordu", 40.98, 37.88, 230000),
    ("Osmaniye", 37.07, 36.25, 250000), ("Rize", 41.02, 40.52, 110000), ("Sakarya", 40.78, 30.40, 500000),
    ("Samsun", 41.29, 36.33, 700000), ("Siirt", 37.93, 41.94, 140000), ("Sinop", 42.03, 35.15, 40000),
    ("Sivas", 39.75, 37.02, 380000), ("Şanlıurfa", 37.16, 38.80, 1000000), ("Şırnak", 37.52, 42.46, 70000),
    ("Tekirdağ", 40.98, 27.51, 200000), ("Tokat", 40.31, 36.55, 160000), ("Trabzon", 41.00, 39.72, 300000),
    ("Tunceli", 39.11, 39.55, 35000), ("Uşak", 38.68, 29.41, 220000), ("Van", 38.50, 43.38, 550000),
    ("Yalova", 40.65, 29.27, 120000), ("Yozgat", 39.82, 34.81, 110000), ("Zonguldak", 41.45, 31.79, 100000),
]
assert len(TURKIYE) == 81, len(TURKIYE)

# ── Which Natural Earth name field is the local language ──
LANG = {}
for field, codes in {
    "NAME_DE": "DE AT LI",
    "NAME_FR": "FR MC LU HT SN CI ML NE BF GN TD CM GA CG CD MG BJ TG",
    "NAME_ES": "ES MX AR CO CL PE VE EC BO PY UY CU DO GT HN SV NI CR PA PR GQ",
    "NAME_PT": "PT BR AO MZ GW CV ST TL",
    "NAME_IT": "IT SM VA",
    "NAME_NL": "NL SR",
    "NAME_PL": "PL",
    "NAME_SV": "SE",
    "NAME_HU": "HU",
    "NAME_EL": "GR",
    "NAME_RU": "RU BY KZ KG",
    "NAME_UK": "UA",
    "NAME_JA": "JP",
    "NAME_ZH": "CN",
    "NAME_ZHT": "TW HK MO",
    "NAME_KO": "KR KP",
    "NAME_AR": "SA AE EG IQ SY JO LB KW QA BH OM YE LY TN DZ MA SD PS MR",
    "NAME_FA": "IR AF",
    "NAME_HE": "IL",
    "NAME_UR": "PK",
    "NAME_HI": "IN",
    "NAME_BN": "BD",
    "NAME_VI": "VN",
    "NAME_ID": "ID",
}.items():
    for cc in codes.split():
        LANG[cc] = field

# local spellings Natural Earth only has in English
OVERRIDE = {
    "Prague": "Praha", "Copenhagen": "København", "Bucharest": "București", "Belgrade": "Beograd",
    "Sofia": "София", "Riga": "Rīga", "Baku": "Bakı", "Tbilisi": "თბილისი", "Yerevan": "Երևան",
    "Skopje": "Скопје", "Sarajevo": "Sarajevo", "Chisinau": "Chișinău", "Nicosia": "Λευκωσία",
    "Gothenburg": "Göteborg", "Brussels": "Bruxelles", "Antwerp": "Antwerpen", "Ghent": "Gent",
    "Geneva": "Genève", "Zurich": "Zürich", "Lucerne": "Luzern", "Basel": "Basel", "Bern": "Bern",
    "Plzeň": "Plzeň", "Ashgabat": "Aşgabat", "Tashkent": "Toshkent", "Samarkand": "Samarqand", "Bishkek": "Бишкек",
    "Bangkok": "กรุงเทพมหานคร", "Kathmandu": "काठमाडौं", "Ulaanbaatar": "Улаанбаатар",
}


# Turkish spellings Natural Earth gets wrong or leaves out
TR_FIX = {"Plzeň": "Plzen", "Bucharest": "Bükreş", "Ljubljana": "Lübliyana"}


def is_latin(s):
    # Latin letters a Turkish reader can write (no Vietnamese tone marks etc.)
    return all(ord(ch) < 0x180 or not ch.isalpha() for ch in s or "")


TR_KEEP = set("çğıöşüâîûÇĞİÖŞÜÂÎÛ")
SPECIAL = {"đ": "d", "Đ": "D", "ł": "l", "Ł": "L", "ø": "o", "Ø": "O", "æ": "ae", "Æ": "Ae", "ß": "ss", "–": "-", "—": "-", "ʻ": "", "’": "'"}


def turkish_fold(s):
    """Write a name with Turkish letters only: keep ç ğ ı ö ş ü, drop other accents."""
    out = []
    for ch in s:
        if ch in TR_KEEP or ord(ch) < 0x80:
            out.append(ch)
        elif ch in SPECIAL:
            out.append(SPECIAL[ch])
        else:
            base = "".join(c for c in unicodedata.normalize("NFD", ch) if not unicodedata.combining(c))
            out.append(base if base.isascii() else ch)
    return "".join(out)


def ascii_slug(s):
    s = unicodedata.normalize("NFD", s.lower().replace("ı", "i"))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return "".join(ch if ch.isalnum() else "-" for ch in s).strip("-")


def keep(p):
    cls, pop = p.get("FEATURECLA") or "", p.get("POP_MAX") or 0
    if "Admin-0 capital" in cls:
        return True
    if ("Admin-1" in cls or "Admin-0 region" in cls) and "capital" in cls and pop >= 50000:
        return True
    return cls.lower() == "populated place" and pop >= 300000


def native(p):
    en = p.get("NAME_EN") or p.get("NAME")
    if en in OVERRIDE:
        return OVERRIDE[en]
    field = LANG.get(p.get("ISO_A2"))
    return (field and p.get(field)) or p.get("NAME")


def main(src):
    data = json.loads(Path(src).read_text(encoding="utf-8"))
    rows, seen = [], set()
    for f in data["features"]:
        p = f["properties"]
        if p.get("ISO_A2") == "TR" or not keep(p):
            continue
        lon, lat = f["geometry"]["coordinates"][:2]
        local = native(p)
        en = p.get("NAME_EN") or p.get("NAME")
        # the site is Turkish: Turkish name first, else the Latin name Turkish uses, else English
        tr = (p.get("NAME_TR") or "").removesuffix(" Şehri")
        name = TR_FIX.get(en) or (tr if is_latin(tr) else "") or (local if is_latin(local) else en)
        name = turkish_fold(name)
        key = (name, p.get("ISO_A2"))
        if key in seen:
            continue
        seen.add(key)
        rows.append([
            "ne" + str(p["NE_ID"]), name, en if en != name else "", local if local not in (name, en) else "",
            p.get("ISO_A2"), p.get("ADM0NAME"), round(lat, 3), round(lon, 3), int(p.get("POP_MAX") or 0),
        ])
    for name, lat, lon, pop in TURKIYE:
        rows.append(["tr-" + ascii_slug(name), name, "", "", "TR", "Turkey", lat, lon, pop])
    out = Path(__file__).resolve().parent.parent / "cities.json"
    out.write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(rows)} cities → {out} ({out.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main(sys.argv[1])
