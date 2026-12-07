# Relay · Local Video CDN

Relay is a local video content delivery network built for **COEN 6861**. It distributes videos from an origin server to selected replicas before playback. When a viewer requests a video, the controller selects an online replica that has a copy and redirects the browser to it. The browser then streams directly from that replica.

The origin, controller, and two replicas run on a single computer. Docker Compose gives each service its own container and keeps video storage on the local machine.

## Quick start with Docker Compose

You need Docker with Compose. On macOS, the browser launcher also requires Bash, OpenSSL, and Google Chrome. Set `CDN_CHROME` to the path of your browser if you use Chromium or install Chrome in a different location.

From the repository root, start the stack and open the dashboard:

```sh
docker compose up --build -d
docker compose ps
bash scripts/open-h2-browser.sh
```

The script opens [the Relay dashboard](https://127.0.0.1:4000) in a separate Chrome profile that accepts the project certificate by its public-key fingerprint. The `tls-init` container prepares the certificate and exits. The first build may download Docker images and build packages.

## Use the dashboard

1. **Add a video.** In **Distribution → Origin library**, select a file and click **Add to origin**. A fresh Docker origin also includes `sample.mp4` and `second.mp4`. The upload limit is 500 MB. Accepted formats are MP4, WebM, and Ogg, with playback depending on browser codec support. Use letters, numbers, dots, underscores, and hyphens in filenames. Duplicate filenames are rejected.
2. **Distribute it.** In **Push to replicas**, select the video and one or both destination servers. Click **Push video to selected replicas**. The activity log records the transfer, and the dashboard updates the replica counts.
3. **Play it.** In **Watch videos → Playback library**, click **Play**. The player shows which replica is serving the video. If neither online replica has a copy, playback is unavailable.
4. **Inspect the result.** Open **Network activity** to see replica health, transfers, controller redirects, and streaming requests. With the same video on both online replicas, fresh playback requests take turns between them.

### Demonstrate failover

Push the same video to both replicas. Stop Replica B, refresh the dashboard, and make a new playback request. Replica A should serve the video while Replica B is offline.

```sh
docker compose stop replica-b
```

Restore Replica B and refresh the dashboard to confirm that it is online and still has the video.

```sh
docker compose start replica-b
```

## Architecture and protocols

| Service | Browser-facing port | Internal port | Role |
| --- | --- | --- | --- |
| `controller` | `4000` | — | Serves the dashboard and returns a `302` redirect to the selected replica. |
| `origin` | — | `4100` | Stores original videos and pushes copies to the selected replicas. |
| `replica-a` | `4101` | `4201` | Receives, stores, and streams video copies. |
| `replica-b` | `4102` | `4202` | Receives, stores, and streams video copies. |

The dashboard, controller redirects, and video streams use **HTTP/2 over TLS**. Docker publishes only the browser-facing ports, bound to `127.0.0.1`. Service requests and video transfers use **cleartext HTTP/2 (h2c)** on the private Compose network. In native mode, the same traffic stays on loopback.

The controller uses **round robin per video** among online replicas holding the requested file. Replicas support byte-range responses so the viewer can seek within a video.

## Verify HTTP/2

In Chrome DevTools, open **Network** and enable the **Protocol** column. Load the dashboard and play a distributed video. The dashboard, redirect, and video requests should show `h2`.

To check the redirect and video response from the terminal, push `sample.mp4` to a replica and run:

```sh
cert=$(mktemp /tmp/relay-cdn-cert.XXXXXX)
docker compose exec -T controller cat /tls/cert.pem > "$cert"
curl --http2 --cacert "$cert" --location --range 0-31 \
  --dump-header - --output /dev/null https://127.0.0.1:4000/play/sample.mp4
rm "$cert"
```

An HTTP/2-capable curl should report `HTTP/2 302` from the controller followed by `HTTP/2 206` from the replica.

## Run without Docker

Install Node.js 18 or newer and OpenSSL. From the repository root, run `npm start`. In a second terminal, open the dashboard with:

```sh
bash scripts/open-h2-browser.sh --native
```

Press `Ctrl+C` in the `npm start` terminal to stop the services. Native mode stores videos under `data/`, separate from Docker storage. The Docker stack, native launcher, and integration tests share ports, so stop any running instance before switching modes.

## Tests and maintenance

Run the integration test with Node.js 18 or newer and OpenSSL:

```sh
npm test
```

The test uses temporary files and checks HTTP/2 negotiation, selected-replica transfers, redirects, round robin, byte ranges, and replica failover.

Use `docker compose logs -f` to follow service logs and `docker compose down` to stop the Docker stack. Named volumes retain the origin library, replica copies, and TLS certificate. Activity history and round-robin positions are kept in memory and reset when their service restarts.
