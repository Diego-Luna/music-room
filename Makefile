# Music Room — root orchestration.
# IV.1: a fresh clone + `make install` downloads every dependency (backend +
# mobile). Other targets delegate to backend/Makefile and the Flutter toolchain.

.PHONY: help install install-backend install-frontend \
	build build-backend build-frontend docker-build \
	test test-backend test-frontend \
	dev up run down logs logs-backend logs-frontend seed seed-invitees loadtest measure clean

BACKEND  = backend
FRONTEND = frontend/music_room_app
COMPOSE  = docker compose -f docker-compose.yml

.DEFAULT_GOAL := help

help:
	@echo "Music Room — available targets:"
	@echo "  make install        Install backend (npm) + mobile (flutter) deps"
	@echo "  make build          Build backend + mobile"
	@echo "  make docker-build   Build backend + frontend Docker images"
	@echo "  make test           Run backend + mobile test suites"
	@echo "  make dev            Boot infra + backend in watch mode"
	@echo "  make up / run       Start the full docker stack (infra + backend + frontend)"
	@echo "  make down           Stop the full docker stack"
	@echo "  make logs           Follow docker logs (backend + frontend)"
	@echo "  make seed           Reset and seed the database with demo accounts"
	@echo "  make loadtest       Run the k6 load tests (V.7)"
	@echo "  make clean          Remove build artifacts and dependencies"

# ─── Install (the IV.1 entry point) ───────────────────────────────────────────
install: install-backend install-frontend

install-backend:
	$(MAKE) -C $(BACKEND) install

install-frontend:
	cd $(FRONTEND) && flutter pub get

# ─── Build ────────────────────────────────────────────────────────────────────
build: build-backend build-frontend

build-backend:
	$(MAKE) -C $(BACKEND) build

build-frontend:
	cd $(FRONTEND) && flutter build apk --debug

# ─── Tests ────────────────────────────────────────────────────────────────────
test: test-backend test-frontend

test-backend:
	$(MAKE) -C $(BACKEND) test

test-frontend:
	cd $(FRONTEND) && flutter test

# ─── Run / infra (full Docker stack + dev watch mode) ────────────────────────
dev:
	$(MAKE) -C $(BACKEND) dev

docker-build:
	@[ -f $(BACKEND)/.env ] || cp $(BACKEND)/.env.example $(BACKEND)/.env
	$(COMPOSE) --env-file $(BACKEND)/.env build backend frontend

up:
	@[ -f $(BACKEND)/.env ] || cp $(BACKEND)/.env.example $(BACKEND)/.env
	$(COMPOSE) --env-file $(BACKEND)/.env up -d --build

run: up

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f backend frontend

logs-backend:
	$(COMPOSE) logs -f backend

logs-frontend:
	$(COMPOSE) logs -f frontend

# ─── Database seed ────────────────────────────────────────────────────────────
seed:
	$(MAKE) -C $(BACKEND) db-seed

seed-invitees:
	$(MAKE) -C $(BACKEND) db-seed-invitees

# ─── Load tests (V.7) ─────────────────────────────────────────────────────────
loadtest:
	$(MAKE) -C $(BACKEND) loadtest

measure:
	$(MAKE) -C $(BACKEND) measure

# ─── Cleanup ──────────────────────────────────────────────────────────────────
clean:
	$(MAKE) -C $(BACKEND) clean
	cd $(FRONTEND) && flutter clean
