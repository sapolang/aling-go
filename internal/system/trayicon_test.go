package system

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func encodePNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func alphaAt(t *testing.T, data []byte, x, y int) uint8 {
	t.Helper()
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("decode png: %v", err)
	}
	r, _, _, a := img.At(x, y).RGBA()
	if a>>8 == 0 {
		if r != 0 {
			t.Fatalf("transparent pixel at (%d,%d) has nonzero color", x, y)
		}
		return 0
	}
	return uint8(a >> 8)
}

func TestTrayTemplateIconTransparentBackgroundStaysTransparent(t *testing.T) {
	// 模拟带透明背景的图标：中间深色笔画，四周透明。
	const srcSize = 100
	src := image.NewNRGBA(image.Rect(0, 0, srcSize, srcSize))
	for y := 0; y < srcSize; y++ {
		for x := 0; x < srcSize; x++ {
			if x >= 35 && x < 65 && y >= 35 && y < 65 {
				src.SetNRGBA(x, y, color.NRGBA{R: 20, G: 30, B: 20, A: 255})
			}
			// 其余像素保持透明（A=0）
		}
	}

	got, err := TrayTemplateIcon(encodePNG(t, src))
	if err != nil {
		t.Fatalf("TrayTemplateIcon: %v", err)
	}

	// 输出固定 44x44，中心区域对应源图深色块，应为实心。
	if a := alphaAt(t, got, 22, 22); a != 255 {
		t.Errorf("center alpha = %d, want 255 (dark stroke)", a)
	}
	// 四角对应源图透明区域，必须保持透明，否则菜单栏会出现黑块。
	for _, p := range [][2]int{{0, 0}, {43, 0}, {0, 43}, {43, 43}} {
		if a := alphaAt(t, got, p[0], p[1]); a != 0 {
			t.Errorf("corner (%d,%d) alpha = %d, want 0 (transparent)", p[0], p[1], a)
		}
	}
}

func TestTrayTemplateIconOpaqueBackgroundUnchanged(t *testing.T) {
	// 不透明白底 + 深色笔画的行为应与改动前一致。
	const srcSize = 100
	src := image.NewNRGBA(image.Rect(0, 0, srcSize, srcSize))
	for y := 0; y < srcSize; y++ {
		for x := 0; x < srcSize; x++ {
			c := color.NRGBA{R: 255, G: 255, B: 255, A: 255}
			if x >= 35 && x < 65 && y >= 35 && y < 65 {
				c = color.NRGBA{R: 20, G: 30, B: 20, A: 255}
			}
			src.SetNRGBA(x, y, c)
		}
	}

	got, err := TrayTemplateIcon(encodePNG(t, src))
	if err != nil {
		t.Fatalf("TrayTemplateIcon: %v", err)
	}
	if a := alphaAt(t, got, 22, 22); a != 255 {
		t.Errorf("center alpha = %d, want 255", a)
	}
	if a := alphaAt(t, got, 0, 0); a != 0 {
		t.Errorf("corner alpha = %d, want 0", a)
	}
}
