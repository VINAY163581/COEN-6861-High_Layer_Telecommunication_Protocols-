# Relay · Local Video CDN

Relay is a local video content delivery network for **COEN 6861**. The origin pushes videos to selected replicas before playback. For each playback request, the controller selects an online replica that has the video and redirects the browser there to stream it. Docker Compose runs the origin, controller, and two replicas on one machine and stores video files locally.

## Quick start with Docker Compose

Install Docker with Compose. On macOS, the browser launcher uses Bash, OpenSSL, and Google Chrome. Set `CDN_CHROME` to your browser executable if you use Chromium or Chrome is installed in a different location.

From the repository root, start the stack and open the dashboard:

```sh
docker compose up --build -d
docker compose ps
bash scripts/open-h2-browser.sh
```

The launcher opens [the Relay dashboard](https://127.0.0.1:4000) in a separate Chrome profile using the project certificate's public-key fingerprint. The first build may download Docker images and packages.

### Check the containers

`docker compose ps` shows the four running CDN services under the `local-video-cdn` project. Docker Desktop may show container names such as `replica-b-1`. Use the service name `replica-b` in Compose commands.

`tls-init` is a setup service that creates or reuses the local TLS certificate in a named volume, then exits. Use `docker compose ps -a` to include exited containers. When the setup container is listed after a successful run, its status is `Exited (0)`.

## Use the dashboard

1. **Add or select a video.** In **Distribution → Origin library**, select a file, such as `first.mp4`, and click **Add to origin**. A newly initialized Docker origin volume includes the bundled `sample.mp4` and `second.mp4` clips.
2. **Distribute it.** In **Push to replicas**, select the video and one or both destination servers. Click **Push video to selected replicas**. The activity log records the transfer, and the dashboard updates the replica counts.
3. **Play it.** In **Watch videos → Playback library**, click **Play**. The player shows which replica is serving the video. If neither online replica has a copy, playback is unavailable.
4. **Inspect the result.** Open **Network activity** to see replica health, transfers, controller redirects, and streaming requests. When both online replicas have the video, successive playback requests take turns between them.

Uploads can be up to 500 MB in MP4, WebM, or Ogg format. Playback depends on browser codec support. Filenames can contain letters, numbers, dots, underscores, and hyphens. Each filename must be unique in the origin library.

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

To verify both responses from the terminal, push a video to a replica and set `video` to that filename before running these commands:

```sh
video=sample.mp4
cert=$(mktemp /tmp/relay-cdn-cert.XXXXXX)
docker compose exec -T controller cat /tls/cert.pem > "$cert"
curl --http2 --cacert "$cert" --location --range 0-31 \
  --dump-header - --output /dev/null "https://127.0.0.1:4000/play/$video"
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

Use `docker compose logs -f` to follow service logs. Run `docker compose down` to stop the stack. The named volumes retain the origin library, replica copies, and TLS certificate. Restarting a service clears its in-memory activity history or round-robin position.
