# Checkout architecture

This page describes the `checkout` Helm chart in `test/fixtures/source/charts/checkout`, the release fixture for the Helm Architecture canvas.

## What the chart declares

In namespace `shop`, both profiles render:

- a Deployment, a Service and a Secret, all named `checkout`
- an unreferenced ConfigMap `fixture-info`, from the vendored `fixture-info` subchart

The relationships between them:

- the Service selects the Deployment's Pods with `app=checkout`
- the Deployment reads the Secret through `envFrom`

The prod profile also adds an Ingress, `checkout`, that routes to the Service, and raises the Deployment from 1 to 3 replicas.

The diagram below shows declared, client-rendered configuration (`helm template`), not the state of a running cluster.

## Prod diagram

<!-- helm-architecture:checkout-prod:start -->
![Checkout prod architecture](./diagrams/checkout-prod.svg)
<!-- helm-architecture:checkout-prod:end -->

The lines between the two `helm-architecture:checkout-prod` markers are replaced by `publish_diagram` when it is called with `updateDocs: true`. Everything else on this page is left byte for byte as it is. The image lives in `docs/diagrams/checkout-prod.svg`.

## Refreshing the diagram

Ask Copilot to re-render the chart with `values/common.yaml` and `values/prod.yaml`, submit it to the Helm Architecture canvas, and publish it. The canvas writes the exact image it shows for the current revision, so publishing the same revision twice gives identical bytes.

The view the image was published with (grouping, direction and hidden kinds) is saved next to it in `docs/diagrams/checkout-prod.view.yaml`. A new canvas applies it automatically when the prod diagram is submitted, so a refresh starts from the published view. Changing the view does not touch that file; publishing again, or **Save view** in the panel, updates it. Commit the image and its view file together.
