"""Generate a synthetic image for the connection check."""
import base64
import struct
import zlib


def picture():
    def chunk(name, data):
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))

    size = 128
    pixels = (b"\0" + b"\x00\x00\xff" * size) * size
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">2I5B", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(pixels))
        + chunk(b"IEND", b"")
    )
    return "data:image/png;base64," + base64.b64encode(png).decode()


def payload(model):
    return dict(
        model=model,
        stream=True,
        store=False,
        input=[
            dict(
                role="user",
                content=[
                    dict(type="input_text", text="Name the color of this square in one English word."),
                    dict(type="input_image", image_url=picture()),
                ],
            )
        ],
    )
