# Local end-to-end workflow. Needs: docker, kind, kubectl. `make demo` does it all.
IMAGE := shortlink:dev

.PHONY: install test build kind-up load deploy smoke demo clean

install:
	npm install

test:
	npm test

build:
	docker build -t $(IMAGE) .

# Create the cluster and install ingress-nginx + metrics-server (for the HPA).
kind-up:
	kind create cluster --config kind-config.yaml
	kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
	kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
	kubectl -n kube-system patch deployment metrics-server --type=json \
	  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
	kubectl wait --namespace ingress-nginx --for=condition=ready pod \
	  --selector=app.kubernetes.io/component=controller --timeout=120s

# kind doesn't pull from your local Docker daemon — load the image into it.
load:
	kind load docker-image $(IMAGE)

deploy:
	kubectl apply -k k8s/overlays/local
	kubectl rollout status deployment/shortlink --timeout=90s

# Create a short link and follow it, end to end through the ingress.
smoke:
	@echo "127.0.0.1 shortlink.local is assumed to be in /etc/hosts"
	@CODE=$$(curl -s -X POST http://shortlink.local/api/links \
	  -H 'content-type: application/json' \
	  -d '{"url":"https://kubernetes.io"}' | sed 's/.*"code":"\([^"]*\)".*/\1/'); \
	  echo "created /$$CODE"; \
	  curl -s -o /dev/null -w "resolve -> HTTP %{http_code} -> %{redirect_url}\n" http://shortlink.local/$$CODE

demo: build kind-up load deploy
	@echo "Add '127.0.0.1 shortlink.local' to /etc/hosts, then: make smoke"

clean:
	kind delete cluster
