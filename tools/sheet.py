"""Puts pictures from look.mjs side by side: sheet.py out.png a.png b.png ..."""
import sys
from PIL import Image
out, *names = sys.argv[1:]
ims = [Image.open(n).convert("RGB") for n in names]
ims = [m.resize((930, round(930 * m.height / m.width))) for m in ims]
h = max(m.height for m in ims)
s = Image.new("RGB", (1860, h * ((len(ims) + 1) // 2)))
for i, m in enumerate(ims): s.paste(m, ((i % 2) * 930, (i // 2) * h))
s.save(out)
