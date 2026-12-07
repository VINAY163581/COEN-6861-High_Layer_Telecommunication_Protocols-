# Local Video CDN

This COEN 6861 project runs an origin, a controller and two replicas on one computer. The assignment rules out cloud-based designs. Docker Compose is the project's setup for running each service in its own local container.

## Start with Docker Compose

With Docker Desktop running, open a terminal in the project directory and start the four containers:

```sh
docker compose up --build -d
docker compose ps
```

The dashboard is at **https://127.0.0.1:4000**. The `tls-init` service creates a certificate for the local CDN and stores it in a Docker volume. On macOS, open the dashboard using a separate Chrome profile that accepts this certificate by its public-key fingerprint:

```sh
bash scripts/open-h2-browser.sh
```

Docker may download build images or packages the first time you build. Video distribution and playback run on your computer.

The Compose services are `origin`, `controller`, `replica-a` and `replica-b`. The controller UI and the two playback ports are published only to `127.0.0.1` on the host, on ports 4000, 4101 and 4102. The origin and the replicas’ internal HTTP/2 endpoints are reached inside the Compose network.

Use `docker compose logs -f` to follow service activity in the terminal and `docker compose down` to stop and remove the containers. The named volumes keep your video library and replica copies when you bring the containers back up. The two sample videos are available on the origin when its volume is first initialized.

### Try replica failover

Push the same sample video to both replicas. Stop Replica B and start the video again. The controller will route the request to Replica A while Replica B is offline.

```sh
docker compose stop replica-b
```

Start Replica B again and refresh the dashboard to see it return online. Its stored copies remain available after restart.

```sh
docker compose start replica-b
```

## Start with Node.js

With Node.js 18 or newer and OpenSSL installed, run `npm start` in the project directory. In another terminal, run `bash scripts/open-h2-browser.sh --native` to open **https://127.0.0.1:4000**. Press `Ctrl+C` in the first terminal to stop the processes. This mode uses the project’s local `data/` directory, separate from Docker's storage. Leave ports 4000, 4100–4102 and 4201–4202 free before starting. Choose one startup mode at a time.

## Use the application

1. Use one of the two included original sample videos, or add your own using **Add to origin**. MP4 (H.264), WebM and Ogg video files are supported by the server; actual playback depends on the browser's codec support. Names may contain letters, numbers, dots, underscores and hyphens, and the maximum upload size is 500 MB. A filename already on the origin cannot be overwritten through the interface.
2. Select the video and one or both replicas, then choose **Push video to selected replicas**. This explicitly pushes the file from the origin to the selected replicas before playback. The activity feed and replica status show the results.
3. In the watch section, play the video. The request first reaches the controller, which selects an online replica containing that video and sends an HTTP redirect. The browser then streams the video directly from the selected replica.
4. Request the video again to see per-video round-robin selection when both replicas have it. Seek within the player to exercise byte-range streaming. The activity feed shows push, route and stream events.

The controller excludes replicas that are offline or do not have the requested video. If no online replica has the video, it returns an error. Docker keeps uploads and replica copies in separate named volumes. With the native launcher, they are stored under `data/`. Activity logs and the round-robin position reset when the corresponding service restarts.

## Architecture and protocols

```text
Distribution before playback
Origin (4100) -- HTTP/2 push --> Replica A (4201) and/or Replica B (4202)

Video request and playback
Browser  -- HTTP/2 request ------> Controller (4000)
Browser  <-- HTTP/2 302 redirect -- Controller (4000)
Browser  <-- HTTP/2 video bytes --- Chosen replica (4101 or 4102)
```

The dashboard, controller redirect and browser-to-replica playback use HTTP/2 over TLS. Origin-to-replica distribution and internal service requests use cleartext HTTP/2 (h2c). In Docker, services reach each other by name on the local Compose network. In native mode, they reach each other over loopback. The replicas serve video using HTTP byte ranges, so compatible browsers can seek without downloading the entire file first.

The controller checks replica status before routing. In Compose, the replica processes can keep serving video copies even if the origin container is stopped. The CDN runs with fixed ports on a single machine.

## Verify

In Chrome DevTools, open **Network** and enable the **Protocol** column. After you push and play a video, the dashboard, redirect and video requests should show `h2`.

You can also check the response headers from a terminal. Start the Docker services, push `sample.mp4` to a replica, then run the following commands with an HTTP/2-capable curl. The expected responses are `HTTP/2 302` from the controller and `HTTP/2 206` from the selected replica.

```sh
cert=$(mktemp /tmp/coen6861-cdn-cert.XXXXXX)
docker compose exec -T controller cat /tls/cert.pem > "$cert"
curl --http2 --cacert "$cert" --location --range 0-31 \
  --dump-header - --output /dev/null https://127.0.0.1:4000/play/sample.mp4
rm "$cert"
```

Run the automated integration checks with:

```sh
npm test
```

Stop the Compose services or the native launcher first, because the checks use the same ports. Tests exercise the actual local services; the environment must allow processes to bind local sockets. The test suite uses its own test video and cleans up its own test data.
