import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Infisical from "@alchemy.run/infisical";
import * as Docker from "@alchemy.run/docker";
import * as Alchemy from "alchemy";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

const PG_BACKUP_VERSION = "0.2.0";
const IMAGE = `ghcr.io/niuluc/pg-backup:${PG_BACKUP_VERSION}`;

const state = Layer.unwrap(
  Effect.map(Stage, (stage) => (stage === "prod" ? Cloudflare.state() : Alchemy.localState())),
);

export default Alchemy.Stack(
  "pg-backup",
  {
    providers: Docker.providers(),
    state,
    secrets: [Infisical.Secrets({ project: "pg-backup", environment: "prod" })],
  },
  Effect.gen(function* () {
    // Swarm manager: services are created here and scheduled by the Swarm.
    const manager = yield* Docker.Context("hetzner-manager", {
      name: "pg-backup-hetzner-manager",
      docker: "host=ssh://hetzner-manager",
      description: "hetzner Swarm manager (pg-backup stack)",
    });

    // A `local` volume lives on one node, so it is created where the tier==prod task runs.
    const workerProd = yield* Docker.Context("hetzner-worker-prod", {
      name: "pg-backup-hetzner-worker-prod",
      docker: "host=ssh://hetzner-worker-prod",
      description: "hetzner tier==prod worker (pg-backup data volume)",
    });

    // Holds state.json and the tsnet node key; losing it means re-adding databases and a new node.
    const data = yield* Docker.Volume("data", {
      context: workerProd,
      name: "pg-backup-data",
    }).pipe(Alchemy.RemovalPolicy.protect());

    // Needed only on the first start; tsnet then keeps its node key on the volume.
    const tsAuthKey = yield* Config.option(Config.Redacted("TS_AUTHKEY"));

    const service = yield* Docker.Service("pg-backup", {
      context: manager,
      name: "pg-backup",
      image: IMAGE,
      replicas: 1,
      placement: { constraints: ["node.labels.tier==prod"] },
      networks: ["dokploy-network"],
      volumes: [{ hostPath: data.name, containerPath: "/data" }],
      environment: {
        DATA_DIR: "/data",
        TS_HOSTNAME: "pg-backup",
        ALLOWED_USERS: yield* Config.String("ALLOWED_USERS"),
        S3_ENDPOINT: yield* Config.String("S3_ENDPOINT"),
        S3_BUCKET: yield* Config.String("S3_BUCKET"),
        S3_ACCESS_KEY_ID: yield* Config.Redacted("S3_ACCESS_KEY_ID"),
        S3_SECRET_ACCESS_KEY: yield* Config.Redacted("S3_SECRET_ACCESS_KEY"),
        SLACK_BOT_TOKEN: yield* Config.Redacted("SLACK_BOT_TOKEN"),
        SLACK_CHANNEL: yield* Config.String("SLACK_CHANNEL"),
        ...(Option.isSome(tsAuthKey) ? { TS_AUTHKEY: tsAuthKey.value } : {}),
      },
      // Two tasks at once would share one tsnet identity and one state.json.
      updateConfig: { parallelism: 1, order: "stop-first", failureAction: "rollback" },
      restartPolicy: { condition: "any", delay: "10s" },
      // A running pg_dump or restore gets time to finish or fail cleanly.
      stopGracePeriod: "120s",
      labels: { "managed-by": "alchemy", stack: "pg-backup" },
    });

    return { service: service.name, volume: data.name, image: IMAGE };
  }),
);
