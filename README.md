# Local Video CDN

This COEN 6861 project runs an origin, a controller and two replicas on one computer. The assignment rules out cloud-based designs. Docker Compose is the project's setup for running each service in its own local container.

## Start with Docker Compose

With Docker Desktop running, open a terminal in the project directory and start the four containers:

```sh
docker compose up --build -d
docker compose ps
```

Open **http://127.0.0.1:4000** in your browser. Docker may download the Node.js base image the first time you build. Video distribution and playback run on your computer after that.

The Compose services are `origin`, `controller`, `replica-a` and `replica-b`. The controller UI and the two playback ports are published only to `127.0.0.1` on the host, on ports 4000, 4101 and 4102. The origin and the replicas' HTTP/2 receivers are reached inside the Compose network.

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

Run `npm start` in the project directory with Node.js 18 or newer, then open **http://127.0.0.1:4000**. Press `Ctrl+C` in that terminal to stop the processes. This mode uses the project’s local `data/` directory, separate from Docker's storage. Leave ports 4000, 4100–4102 and 4201–4202 free before starting. Choose one startup mode at a time.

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
Browser  -- HTTP/1.1 request --> Controller (4000)
Browser  <-- HTTP 302 redirect -- Controller (4000)
Browser  <-- video bytes ------- Chosen replica (4101 or 4102)
```

Origin-to-replica distribution uses cleartext HTTP/2 (h2c). In Docker, services reach each other by name on the local Compose network. In native mode, they reach each other over loopback. The dashboard, controller redirect, status checks and browser-to-replica playback use HTTP/1.1. The replicas serve video using HTTP byte ranges, so compatible browsers can seek without downloading the entire file first.

The controller checks replica status before routing. In Compose, the replica processes can keep serving video copies even if the origin container is stopped. The CDN runs with fixed ports on a single machine.

## Verify

Run the automated integration checks with:

```sh
npm test
```

Stop the Compose services or the native launcher first, because the checks use the same ports. Tests exercise the actual local services; the environment must allow processes to bind local sockets. The test suite uses its own test video and cleans up its own test data.
