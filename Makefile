# Makefile — 不用 PHP 產生頁面：Node 版與 Go 版（docs/nophp.md）。`make` 或 `make help` 列出全部指令。
#
# 可調的變數（例如 make go-edition VERSION=dev）：
#   VERSION      瀏覽器版的版本（x.y 或 dev）                 預設 0.12
#   LOCALE       render 用的語言（例如 ja、zh-Hant、en-XA）    預設英文
#   HOST         伺服器聽哪個位址；0.0.0.0 = 所有位址（區網其他電腦也能開） 預設 127.0.0.1
#   PORT         開發伺服器／單一執行檔的連接埠               預設 8000
#   RENDER       單一執行檔打包時用哪一版產生頁面             預設 node（node / go / php）
#   TARGET_OS    單一執行檔的目標系統（linux darwin windows） 預設本機
#   TARGET_ARCH  單一執行檔的目標架構（amd64 arm64）          預設本機

VERSION     ?= 0.12
LOCALE      ?=
HOST        ?= 127.0.0.1
PORT        ?= 8000
RENDER      ?= node
TARGET_OS   ?= $(shell go env GOOS 2>/dev/null || echo linux)
TARGET_ARCH ?= $(shell go env GOARCH 2>/dev/null || echo amd64)

NODE    ?= node
GO_DIR  := devshell/nophp/go
NOPHP   := .cc-nophp/bin/nophp
OUT     := .cc-nophp/out
SEMVER  := $(if $(filter dev,$(VERSION)),dev,$(VERSION).0)
EXE     := $(if $(filter windows,$(TARGET_OS)),.exe,)
SERVER  := dist/cadcraft-edition-v$(SEMVER)-$(TARGET_OS)-$(TARGET_ARCH)$(EXE)
LANGARG := $(if $(LOCALE),--lang $(LOCALE),)
GO_ENV  := CC_RENDER=go NOPHP_BIN=$(CURDIR)/$(NOPHP)

.DEFAULT_GOAL := help
.PHONY: help node-serve node-render node-edition node-check \
	go-generate go-build go-serve go-render go-edition go-check \
	server server-run compare-ref compare compare-node compare-go test clean

help: ## 列出指令
	@echo "Node 版（不需要編譯）"
	@grep -hE '^node-[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-14s %s\n", $$1, $$2}'
	@echo "Go 版（需要 Go 1.24+）"
	@grep -hE '^go-[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-14s %s\n", $$1, $$2}'
	@echo "Go 單一執行檔（瀏覽器版＋伺服器）"
	@grep -hE '^server[a-z-]*:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-14s %s\n", $$1, $$2}'
	@echo "驗證與清理"
	@grep -hE '^(compare[a-z-]*|test|clean):.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-14s %s\n", $$1, $$2}'
	@echo
	@echo "目前變數：VERSION=$(VERSION) LOCALE=$(LOCALE) HOST=$(HOST) PORT=$(PORT) RENDER=$(RENDER) TARGET_OS=$(TARGET_OS) TARGET_ARCH=$(TARGET_ARCH)"

# ------------------------------------------------------------------ Node 版

node-serve: ## 開發伺服器（Node 版產生頁面）
	CC_RENDER=node $(NODE) devshell/serve.mjs --host $(HOST) --port $(PORT)

node-render: ## 產生開發版頁面 → .cc-nophp/out/node.html（LOCALE=ja 換語言）
	@mkdir -p $(OUT)
	$(NODE) devshell/nophp/node/php.mjs devshell/render.php $(LANGARG) > $(OUT)/node.html
	@echo "→ $(OUT)/node.html ($$(wc -c < $(OUT)/node.html) bytes)"

node-edition: ## 打包瀏覽器版 → dist/cadcraft-browser-edition-v<版本>/
	CC_RENDER=node $(NODE) devshell/edition.mjs --version $(VERSION)

node-check: ## 轉換全部範本並列出缺少的函式（不執行）
	$(NODE) devshell/nophp/node/inc2js.mjs --check devshell/render.php app/ui.inc app/settings.inc \
		devshell/site/core/components/app-settings.inc devshell/site/core/components/app-splash.inc

# ------------------------------------------------------------------ Go 版

go-generate: ## 把 PHP 範本轉成 Go（改了 .inc 之後要跑）→ devshell/nophp/go/tpl/
	cd $(GO_DIR) && go generate ./...

go-build: go-generate ## 轉換並編譯 → .cc-nophp/bin/nophp
	cd $(GO_DIR) && go build -o $(CURDIR)/$(NOPHP) ./cmd/nophp
	@echo "→ $(NOPHP)：取代 php 指令的程式（不是伺服器），給它 PHP 檔就印出 HTML："
	@echo "    $(NOPHP) devshell/render.php [--lang ja] [--edition $(VERSION)] > page.html"
	@echo "  要用瀏覽器開：make go-serve（開發伺服器）或 make server-run（單一執行檔）"

go-serve: go-build ## 開發伺服器（Go 版產生頁面）
	$(GO_ENV) $(NODE) devshell/serve.mjs --host $(HOST) --port $(PORT)

go-render: go-build ## 產生開發版頁面 → .cc-nophp/out/go.html（LOCALE=ja 換語言）
	@mkdir -p $(OUT)
	./$(NOPHP) devshell/render.php $(LANGARG) > $(OUT)/go.html
	@echo "→ $(OUT)/go.html ($$(wc -c < $(OUT)/go.html) bytes)"

go-edition: go-build ## 打包瀏覽器版 → dist/cadcraft-browser-edition-v<版本>/
	$(GO_ENV) $(NODE) devshell/edition.mjs --version $(VERSION)

go-check: ## 轉換全部範本並列出缺少的函式（不寫檔）
	cd $(GO_DIR) && go run ./cmd/inc2go -check

# ------------------------------------------------------------------ Go 單一執行檔

server: $(if $(filter go,$(RENDER)),go-build,) ## 瀏覽器版包成單一執行檔 → dist/cadcraft-edition-v<版本>-<os>-<arch>
	CC_RENDER=$(RENDER) $(if $(filter go,$(RENDER)),NOPHP_BIN=$(CURDIR)/$(NOPHP),) $(NODE) devshell/nophp/build-edition-server.mjs \
		--version $(VERSION) --os $(TARGET_OS) --arch $(TARGET_ARCH)

server-run: ## 執行單一執行檔（沒有就先建）並開瀏覽器（HOST=0.0.0.0 時不開）
	@test -x $(SERVER) || $(MAKE) server TARGET_OS=$(TARGET_OS) TARGET_ARCH=$(TARGET_ARCH)
	./$(SERVER) --addr $(HOST):$(PORT) $(if $(filter 0.0.0.0,$(HOST)),,--open)

# ------------------------------------------------------------------ 驗證與清理

compare-ref: ## 用 Docker 的 PHP 8.3 產生對照組（或 PHP_BIN=/path/php）
	$(NODE) devshell/nophp/compare.mjs --ref

compare: ## Node 版與 Go 版都和真 PHP 逐 byte 比對（先跑 compare-ref）
	$(NODE) devshell/nophp/compare.mjs

compare-node: ## 只比 Node 版
	$(NODE) devshell/nophp/compare.mjs --only node

compare-go: go-generate ## 只比 Go 版
	$(NODE) devshell/nophp/compare.mjs --only go

test: ## 不需要 PHP 的回歸測試（test-nophp、test-devshell-lang）
	npm test -- --only test-nophp.mjs --offline
	npm test -- --only test-devshell-lang.mjs --offline

clean: ## 刪掉 Go 版執行檔、render 輸出與單一執行檔（保留 PHP 對照組）
	rm -f $(NOPHP) $(OUT)/node.html $(OUT)/go.html
	rm -f dist/cadcraft-edition-v*-linux-* dist/cadcraft-edition-v*-darwin-* dist/cadcraft-edition-v*-windows-*
