# Worker Topology

Each queue worker runs as a single active consumer. Followers stay hot
but refuse jobs until the leader's lease expires.

## Leader election

- Redis-backed lock keyed per-queue: `worker:lock:<queue>`.
- Lease TTL: 30s; followers poll every 10s.
- On loss of the Redis connection, the leader voluntarily steps down and
  the readiness probe reports non-ready until the lock is reacquired.

## Readiness

The `/healthz/ready` endpoint returns 503 on followers. The LB only
routes health-check traffic to the active instance so Grafana's
"active worker count" panel stays truthful.

## Failover

Mean failover takes <= 60s (lease TTL + poll jitter). For jobs in
flight when the leader dies, the consumer uses `basic.ack` only after
the handler finishes, so the broker redelivers to the new leader.

## Rolling deploys

During a rolling deploy, the retiring pod drains by stepping down
before `SIGTERM` propagates to Node. The orchestrator's
`preStop` hook sleeps 5s to give the follower time to acquire the lock.
