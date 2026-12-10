# Generates the app icon (PNG + ICO) without third-party libs: rounded blue square with a headset glyph.
import struct, zlib, sys, math
def png(w, h, px):
    raw = b''.join(b'\x00' + bytes(px[y*w*4:(y+1)*w*4]) for y in range(h))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
def draw(n, accent):
    px = bytearray(n*n*4); r = n*0.22
    for y in range(n):
        for x in range(n):
            cx, cy = min(max(x+.5, r), n-r), min(max(y+.5, r), n-r)
            if math.hypot(x+.5-cx, y+.5-cy) > r: continue
            t = y/n; col = (int(30+20*t), int(110-30*t), int(235-25*t))
            u, v = (x+.5)/n-.5, (y+.5)/n-.5; d = math.hypot(u, v+.02)
            white = (.25 < d < .31 and v < .05) or (abs(u) > .19 and abs(u) < .31 and .0 < v < .22) or (math.hypot(u, v-.1) < .07 and accent)
            c = (255, 255, 255) if white else col
            px[(y*n+x)*4:(y*n+x)*4+4] = bytes((*c, 255))
    return png(n, n, px)
for app, accent in (('teacher', True), ('student', False)):
    big = draw(256, accent)
    open(f'{sys.argv[1]}/apps/{app}/icons/icon.png', 'wb').write(big)
    ico = struct.pack('<HHH', 0, 1, 1) + struct.pack('<BBBBHHII', 0, 0, 0, 0, 1, 32, len(big), 22) + big
    open(f'{sys.argv[1]}/apps/{app}/icons/icon.ico', 'wb').write(ico)
