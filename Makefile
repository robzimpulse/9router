# 9router local Docker workflow (build from source)
#
# Targets:
#   make build   — build image from source
#   make up      — build (if needed) + start services (host port 20129 → container 20128)
#   make up-logs — start + follow container logs
#   make down    — stop services (keep data volumes)
#   make logs    — follow container logs
#   make ps      — show running services
#   make clean   — stop + remove container + remove local image (data dir untouched)

IMAGE = 9router:local
COMPOSE = docker compose

.PHONY: build up up-logs down logs ps clean

build:
	$(COMPOSE) build 9router

up: build
	$(COMPOSE) up -d

up-logs: build
	$(COMPOSE) up -d
	$(COMPOSE) logs -f 9router

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f 9router

ps:
	$(COMPOSE) ps

clean:
	$(COMPOSE) down --rmi local
	@echo "Removed local image $(IMAGE) (data at ~/DockerSharedFile/9router untouched)"
