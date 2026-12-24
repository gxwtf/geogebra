#!/usr/bin/env python3
"""生成 PWA 图标（仅开发时使用，产物已提交到 site/icons/）。
绘制自己的几何图标，不使用 GeoGebra 官方 logo。
"""
from pathlib import Path
from PIL import Image, ImageDraw

SITE = Path(__file__).resolve().parents[2] / "site"
OUT = SITE / "icons"
S = 1024  # 先画 1024，再缩放抗锯齿
BLUE = (21, 101, 192, 255)
BLUE_DARK = (13, 71, 161, 255)
WHITE = (255, 255, 255, 255)
YELLOW = (255, 202, 40, 255)
ORANGE = (255, 112, 67, 255)


def draw_icon(maskable: bool = False, rounded: bool = True) -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 背景
    if maskable:
        d.rectangle([0, 0, S, S], fill=BLUE)
    elif rounded:
        d.rounded_rectangle([0, 0, S, S], radius=224, fill=BLUE)
    else:
        d.rectangle([0, 0, S, S], fill=BLUE)

    # maskable 的安全区约为中心 80% 圆，把图形缩到中心 60%
    k = 0.62 if maskable else 1.0
    cx = cy = S / 2

    def pt(x, y):
        return (cx + (x - 512) * k, cy + (y - 512) * k)

    # 坐标轴
    d.line([pt(104, 368), pt(408, 368)], fill=(255, 255, 255, 220), width=int(18 * k))
    d.line([pt(256, 108), pt(256, 396)], fill=(255, 255, 255, 220), width=int(18 * k))

    # 抛物线（用多段线近似）
    points = []
    for i in range(0, 101):
        t = -1 + 2 * i / 100  # -1..1
        x = 256 + 138 * t
        y = 318 - 178 * (t * t)
        points.append(pt(x, y))
    d.line(points, fill=WHITE, width=int(26 * k), joint="curve")

    # 两个点
    for (x, y, color) in [(164, 252, YELLOW), (348, 252, ORANGE)]:
        px, py = pt(x, y)
        r = 26 * k
        d.ellipse([px - r, py - r, px + r, py + r], fill=color, outline=WHITE, width=max(2, int(10 * k)))

    return img


def save(img: Image.Image, size: int, name: str):
    out = img.resize((size, size), Image.LANCZOS)
    path = OUT / name
    out.save(path, "PNG", optimize=True)
    print(f"wrote {path} ({out.size[0]}x{out.size[1]}, {path.stat().st_size} bytes)")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    normal = draw_icon(maskable=False)
    maskable = draw_icon(maskable=True)
    save(normal, 192, "icon-192.png")
    save(normal, 512, "icon-512.png")
    save(maskable, 512, "icon-maskable-512.png")
    # apple-touch-icon 不要透明圆角，iOS 会自己切圆角
    apple = Image.new("RGBA", (S, S), BLUE)
    apple.alpha_composite(draw_icon(maskable=False, rounded=True))
    save(apple, 180, "apple-touch-icon.png")


if __name__ == "__main__":
    main()
