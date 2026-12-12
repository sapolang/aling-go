.PHONY: dev build dmg zip exe dist sign sidecar clean run vet tidy frontend-install bindings upgrade-wails lint typecheck test sqlc

APP_NAME = aling-go
SIDECAR_BIN = sidecar/whisper-sidecar
YT_DLP_BIN = sidecar/yt-dlp
# 版本号与 build/config.yml 保持一致（发布时 CI 按 tag 注入）
VERSION ?= $(shell sed -n 's/^  version: "\(.*\)"$$/\1/p' build/config.yml)
ARCH ?= $(shell go env GOARCH)
DMG_FILE = bin/$(APP_NAME)-$(VERSION)-$(ARCH).dmg
ZIP_FILE = bin/$(APP_NAME)-$(VERSION)-darwin-$(ARCH).zip

# macOS (default): make build         → .app
# macOS DMG:       make dmg           → .dmg
# Windows:         make exe           → .exe + 安装程序
# 完整发布:        make dist          → .app + 嵌入侧车

# dev 用独立数据目录，避免与打包版共用；卸载打包版时不会清掉开发数据
dev:
	ALING_DATA_DIR=aling-go-dev wails3 dev

build:
	wails3 build

# wails3 package = build + 生成 .app（输出在 bin/）
package:
	wails3 task package

# 资源是在 package 的临时签名之后才拷入 .app 的，会破坏原有签名封条；
# 必须重新签名，否则 macOS 会判定应用“已损坏，无法打开”
sign:
	codesign --force --deep --sign - "bin/$(APP_NAME).app"
	codesign --verify --deep --strict --verbose=2 "bin/$(APP_NAME).app"

dmg: sidecar package
	install -d "bin/$(APP_NAME).app/Contents/Resources"
	install "$(SIDECAR_BIN)" "bin/$(APP_NAME).app/Contents/Resources/"
	install "$(YT_DLP_BIN)" "bin/$(APP_NAME).app/Contents/Resources/"
	[ ! -f sidecar/ffmpeg ] || install sidecar/ffmpeg "bin/$(APP_NAME).app/Contents/Resources/"
	[ ! -f dict.db ] || install dict.db "bin/$(APP_NAME).app/Contents/Resources/"
	[ ! -f articles.db ] || install articles.db "bin/$(APP_NAME).app/Contents/Resources/"
	$(MAKE) --no-print-directory sign
	@if ! command -v create-dmg >/dev/null 2>&1; then \
		echo "Installing create-dmg..."; \
		brew install create-dmg; \
	fi
	rm -f $(DMG_FILE)
	create-dmg \
		--volname "$(APP_NAME) $(VERSION)" \
		--window-pos 200 120 \
		--window-size 600 300 \
		--icon-size 100 \
		--icon "$(APP_NAME).app" 150 120 \
		--app-drop-link 450 120 \
		$(DMG_FILE) \
		"bin/$(APP_NAME).app"
	@echo "DMG: $(DMG_FILE)"
	du -sh $(DMG_FILE)

# 应用内自动更新使用 zip（Wails v3 updater 只识别 zip/tar.gz），并生成 SHA256SUMS 供校验
# 注意：archive 必须只含一个顶层条目（aling-go.app），不能加 --sequesterRsrc
zip: dmg
	rm -f $(ZIP_FILE)
	ditto -c -k --keepParent "bin/$(APP_NAME).app" $(ZIP_FILE)
	cd bin && shasum -a 256 "$(notdir $(ZIP_FILE))" > SHA256SUMS
	@echo "ZIP: $(ZIP_FILE)"
	du -sh $(ZIP_FILE)

# 需要 Windows + NSIS 环境，并先构建 sidecar（sidecar/ffmpeg.exe、sidecar/whisper-sidecar.exe）
# 产物：bin/$(APP_NAME)-$(VERSION)-$(ARCH)-installer.exe
exe:
	wails3 task windows:package INSTALL_SCOPE=user
	@echo "INSTALLER: bin/$(APP_NAME)-$(VERSION)-$(ARCH)-installer.exe"

dist: sidecar package
	install -d "bin/$(APP_NAME).app/Contents/Resources"
	install "$(SIDECAR_BIN)" "bin/$(APP_NAME).app/Contents/Resources/"
	install "$(YT_DLP_BIN)" "bin/$(APP_NAME).app/Contents/Resources/"
	[ ! -f sidecar/ffmpeg ] || install sidecar/ffmpeg "bin/$(APP_NAME).app/Contents/Resources/"
	[ ! -f dict.db ] || install dict.db "bin/$(APP_NAME).app/Contents/Resources/"
	[ ! -f articles.db ] || install articles.db "bin/$(APP_NAME).app/Contents/Resources/"
	$(MAKE) --no-print-directory sign
	du -sh "bin/$(APP_NAME).app"

sidecar:
	bash sidecar/build.sh

run:
	wails3 task run

clean:
	rm -rf bin
	rm -rf build/bin
	rm -rf sidecar/.whisper-cpp
	rm -f $(SIDECAR_BIN)
	rm -f bin/$(APP_NAME)-*.dmg
	rm -rf frontend/dist

vet:
	go vet ./...

lint:
	@if ! command -v golangci-lint >/dev/null 2>&1; then \
		echo "Installing golangci-lint..."; \
		go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.15.0; \
	fi
	golangci-lint run

typecheck:
	cd frontend && npx tsc --noEmit

test: typecheck
	cd frontend && npm run lint

tidy:
	go mod tidy
	cd frontend && npm install

# 按 internal/store/schema.sql 与 internal/store/queries/ 重新生成类型安全的数据访问代码
# 生成产物 internal/store/userdb/ 需要提交，构建时不依赖 sqlc
sqlc:
	@if ! command -v sqlc >/dev/null 2>&1; then \
		echo "Installing sqlc..."; \
		brew install sqlc; \
	fi
	sqlc generate

frontend-install:
	cd frontend && npm install

# 生成前端 bindings（产物 gitignored）。参数必须与 build/Taskfile.yml 的 generate:bindings 一致：
# -i 生成 TS interface，Go 切片会带 T[] | null；若改用默认 class 模式，可空类型会消失，
# CI 的类型检查就和真实打包产物不一致（曾导致 Release 打包时 tsc 才报错）
bindings:
	wails3 generate bindings -f '-tags production' -clean=true -ts -i

# 升级 Wails 版本：make upgrade-wails            → 最新稳定版
#                 make upgrade-wails VERSION=v3.1.0
# 依次同步 CLI、Go 依赖、前端 runtime，并重新生成绑定，最后做校验
upgrade-wails:
	@set -e; V="$(VERSION)"; \
	if [ -z "$$V" ]; then CLI_ARGS="-latest"; GO_REF="latest"; NPM_REF="latest"; \
	else CLI_ARGS="-version $$V"; GO_REF="$$V"; NPM_REF="$${V#v}"; fi; \
	echo "==> wails3 CLI $$V"; \
	wails3 update cli $$CLI_ARGS; \
	echo "==> go.mod wails/v3@$$GO_REF"; \
	go get "github.com/wailsapp/wails/v3@$$GO_REF"; \
	echo "==> @wailsio/runtime@$$NPM_REF"; \
	( cd frontend && npm install "@wailsio/runtime@$$NPM_REF" ); \
	go mod tidy; \
	echo "==> 重新生成 bindings"; \
	$(MAKE) --no-print-directory bindings; \
	echo "==> 前端构建 + go vet"; \
	( cd frontend && npm run build ); \
	go vet ./...; \
	echo "==> 完成，当前版本: $$(wails3 version 2>&1)"
