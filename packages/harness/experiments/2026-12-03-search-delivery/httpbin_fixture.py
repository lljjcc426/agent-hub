"""Provision upstream httpbin for historical suites that depend on its HTTP and HTTPS endpoints."""
import argparse
import io
import json
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from uuid import uuid4

import docker
from docker.models.containers import ContainerCollection

HERE = Path(__file__).resolve().parent
SERVICE = "kennethreitz/httpbin@sha256:599fe5e5073102dbb0ee3dbb65f049dab44fa9fc251f6835c9990f8fb196a72b"
HOST = "httpbin.org"


def tls_files(folder):
    """The temporary signing key stays outside the daemon and the published records."""
    config = folder / "openssl.cnf"
    config.write_text("""[req]
distinguished_name=dn
prompt=no
[dn]
CN=Harness HTTP fixture CA
[ca]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
nameConstraints=critical,permitted;DNS:httpbin.org
[leaf]
basicConstraints=critical,CA:FALSE
subjectAltName=DNS:httpbin.org
extendedKeyUsage=serverAuth
keyUsage=critical,digitalSignature,keyEncipherment
""")
    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=folder, check=True, capture_output=True)
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "7", "-config", "openssl.cnf",
            "-extensions", "ca", "-keyout", "ca.key", "-out", "ca.crt")
    openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=" + HOST,
            "-keyout", "server.key", "-out", "server.csr")
    openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key",
            "-CAcreateserial", "-days", "7", "-extfile", "openssl.cnf", "-extensions", "leaf", "-out", "server.crt")


def provision(client, image, trust_path):
    if "@sha256:" not in image or not trust_path.startswith("/"):
        raise ValueError("Supply a pinned test image and its absolute CA-bundle path")
    bundle = client.containers.run(image, [trust_path], entrypoint=["cat"], network_disabled=True,
                                   platform="linux/amd64", remove=True)
    if b"BEGIN CERTIFICATE" not in bundle:
        raise ValueError("Expected the upstream test image's existing CA bundle")
    name = "harness-httpbin-" + uuid4().hex[:12]
    labels = {"harness.httpbin.fixture": name}
    network = client.networks.create(name, driver="bridge", labels=labels)
    volume = server = None
    try:
        volume = client.volumes.create(name=name + "-public", labels=labels)
        serve = ("cp /tmp/bundle.pem /fixture/bundle.pem\n"
                 "gunicorn --bind 0.0.0.0:80 --worker-class gevent httpbin:app &\n"
                 "exec gunicorn --bind 0.0.0.0:443 --worker-class gevent "
                 "--certfile /tmp/server.crt --keyfile /tmp/server.key httpbin:app")
        server = client.containers.create(SERVICE, ["-ec", serve], entrypoint=["/bin/sh"], name=name,
                                          labels=labels, network=name, platform="linux/amd64",
                                          volumes={volume.name: {"bind": "/fixture", "mode": "rw"}})
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            tls_files(folder)
            (folder / "bundle.pem").write_bytes(bundle.rstrip() + b"\n" + (folder / "ca.crt").read_bytes())
            archive = io.BytesIO()
            with tarfile.open(fileobj=archive, mode="w") as tar:
                for filename in ("server.key", "server.crt", "bundle.pem"):
                    tar.add(folder / filename, arcname=filename)
            server.put_archive("/tmp", archive.getvalue())
        server.start()
        deadline = time.monotonic() + 30
        health = ("import socket; "
                  "[socket.create_connection(('127.0.0.1',p),2).close() for p in (80,443)]")
        while server.exec_run(["python3", "-c", health]).exit_code:
            if time.monotonic() >= deadline:
                raise RuntimeError("Upstream httpbin failed to bind both ports: " + server.logs().decode()[-500:])
            time.sleep(.3)
        server.reload()
        return {"image": image, "service_image": SERVICE, "network": name, "volume": volume.name,
                "container": server.id, "address": server.attrs["NetworkSettings"]["Networks"][name]["IPAddress"],
                "trust_path": trust_path}
    except Exception:
        if server is not None:
            server.remove(force=True)
        if volume is not None:
            volume.remove()
        network.remove()
        raise


class FixtureContainers(ContainerCollection):
    def create(self, image, command=None, **kwargs):
        f = self.client.fixture
        kwargs.update(network=f["network"], extra_hosts={HOST: f["address"]},
                      mounts=[{"Type": "volume", "Source": f["volume"], "Target": f["trust_path"],
                               "ReadOnly": True, "VolumeOptions": {"Subpath": "bundle.pem"}}])
        return super().create(image, command, **kwargs)


class FixtureClient(docker.DockerClient):
    @property
    def containers(self):
        return FixtureContainers(client=self)


def fixture_client(path):
    f = json.loads(path.read_text())
    client = FixtureClient.from_env(timeout=120)
    server = client.containers.get(f["container"])
    network = server.attrs["NetworkSettings"]["Networks"].get(f["network"], {})
    if (server.status != "running" or server.attrs["Config"]["Image"] != SERVICE
            or network.get("IPAddress") != f["address"]):
        raise RuntimeError("The provisioned httpbin endpoint changed")
    client.fixture = f
    return client


def stop_fixture(path):
    f = json.loads(path.read_text())
    client = docker.from_env(timeout=120)
    targets = []
    for collection, key in ((client.containers, "container"), (client.volumes, "volume"), (client.networks, "network")):
        try:
            target = collection.get(f[key])
        except docker.errors.NotFound:
            continue
        labels = target.attrs.get("Config", {}).get("Labels") or target.attrs.get("Labels") or {}
        if labels.get("harness.httpbin.fixture") != f["network"]:
            raise ValueError("Unexpected fixture resource owner")
        targets.append((key, target))
    for key, target in targets:
        if key == "container":
            target.remove(force=True)
        else:
            target.remove()


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "stop":
        stop_fixture(Path(sys.argv[2]))
    elif len(sys.argv) >= 3 and sys.argv[1] == "score":
        path = Path(sys.argv[2])
        del sys.argv[1:3]
        sys.path.insert(0, str(HERE.parents[1] / "bench"))
        from score_swe import main
        main(client=fixture_client(path))
    else:
        parser = argparse.ArgumentParser()
        parser.add_argument("--image", required=True)
        parser.add_argument("--trust-path", required=True)
        parser.add_argument("--output", type=Path, required=True)
        opts = parser.parse_args()
        if opts.output.exists():
            parser.error("The descriptor already exists")
        info = provision(docker.from_env(timeout=120), opts.image, opts.trust_path)
        opts.output.write_text(json.dumps(info, indent=2) + "\n")
