// Pin the exact publication tested at the candidate's own URL. A green
// publication from before the last save is insufficient for a traffic switch.
export async function cutover({ state, latest, status }, target, job, probe) {
  async function verify() {
    const current = await state(target.release);
    if (current.jobs[0]?.id !== job) throw Error("Obsolete publication");
    if (current.failed) throw Error((await latest(target.release)).error);
    const content = await status();
    if (
      !current.active ||
      !current.ready ||
      content.pending ||
      current.jobs[0].status !== "succeeded" ||
      current.manifest.contentRevision !== "managed-" + content.sequence ||
      current.delivery.status !== "acknowledged" ||
      !current.delivery.acknowledged.includes(target.url + "/api/crosswind")
    )
      throw Error("Publication is not current at the candidate URL");
    return current.manifest;
  }
  const before = await verify();
  const observed = await probe(before.contentRevision);
  const after = await verify();
  if (
    observed.hash !== before.hash ||
    after.hash !== before.hash ||
    after.contentRevision !== before.contentRevision
  )
    throw Error("Candidate CSS changed during verification");
  return {
    job,
    build: target.id,
    release: target.release,
    revision: before.contentRevision,
    hash: before.hash,
  };
}
