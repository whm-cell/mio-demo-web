async (page) => {
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  const url = new URL(page.url());
  check(url.hostname === '127.0.0.1' && url.pathname === '/materials.html', 'Open the disposable materials fixture first');
  const control = `${url.origin}/api/fixture/delete-case`;
  const fixture = await page.request.get(control);
  check(fixture.ok() && (await fixture.json()).state === 'succeeded', 'Start with a fresh local fixture');

  const isDelete = (request) => request.method() === 'POST' && /^\/api\/v1\/materials\/(groups|items)\/[^/]+\/delete$/.test(new URL(request.url()).pathname);
  const deletes = [];
  const pageErrors = [];
  page.on('request', (request) => {
    if (isDelete(request)) deletes.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const dialog = page.locator('#delete-dialog');
  const local = page.locator('#delete-local');
  const upstream = page.locator('#delete-upstream');
  const first = page.locator('#confirm-delete');
  const final = page.locator('#confirm-cascade-delete');
  const cancel = page.locator('#cancel-delete');
  const warning = page.locator('#delete-cascade-warning');
  const groupRow = (name) => page.locator('#groups button').filter({ hasText: name });
  const ready = () => page.waitForFunction(() => !document.querySelector('#check-session').disabled);
  const setCase = async (state) => check((await page.request.post(control, { data: { state } })).ok(), `Fixture case ${state}`);
  const noDeletes = (count) => check(deletes.length === count, 'Unexpected delete POST');

  async function login() {
    await page.locator('#email').fill('offline@fixture.test');
    await page.locator('#password').fill('offline-fixture');
    await page.locator('#login-form button').click();
    await groupRow('产品参考图').waitFor();
    await ready();
  }

  async function createGroup(name) {
    await page.locator('#new-group-name').fill(name);
    await page.locator('#create-group-form button').click();
    await page.locator('#group-name').filter({ hasText: name }).waitFor();
    return page.locator('#group-id').innerText();
  }

  async function openGroupDelete() {
    await page.locator('#remove-group').click();
    await dialog.waitFor();
    check(await local.isChecked() && !await upstream.isChecked() && !await final.isVisible(), 'Every new dialog starts at local scope');
  }

  async function openCascade(name, count, doubleClick = false) {
    await openGroupDelete();
    await upstream.check();
    check(await first.textContent() === '继续', 'Remote group scope should first offer continuation');
    if (doubleClick) await first.dblclick();
    else await first.click();
    await final.waitFor();
    const expected = `永久删除远程素材组「${name}」？该组及删除时组内的全部远程素材都会被永久删除，包括尚未显示在 Mio 中的素材。删除后无法恢复。`;
    check(await warning.innerText() === expected, 'Cascade warning must name the current group and cover undisplayed items');
    check(await page.locator('#delete-count').innerText() === `本地登记素材 ${count} 张`, 'Display local count including zero');
    check((await page.locator('#delete-impact').innerText()).includes('COS 原件会保留。真人授权需通过第三方渠道另行撤销。'), 'Explain COS and real-person authorization');
    check(await final.innerText() === '永久删除整组' && await cancel.innerText() === '取消', 'Show the agreed final actions');
  }

  async function submit(button, doubleClick = false) {
    const count = deletes.length;
    const response = page.waitForResponse((res) => isDelete(res.request()));
    if (doubleClick) await button.dblclick();
    else await button.click();
    const result = await (await response).json();
    await ready();
    noDeletes(count + 1);
    return { ...deletes.at(-1), result };
  }

  async function showNotice(text) {
    const notice = page.locator('#notice');
    await notice.waitFor();
    check((await notice.innerText()).includes(text), `Expected notice ${text}`);
  }

  function verifyPayload(request, kind, id, scope, revision) {
    check(request.path === `/api/v1/materials/${kind}/${id}/delete`, 'Delete request targets the selected resource');
    const { body } = request;
    check(/^[0-9a-f-]{36}$/i.test(body.requestId) && body.revision === revision && body.scope === scope, 'Use requestId, selected revision and scope');
    const cascade = kind === 'groups' && scope === 'upstream';
    check(cascade ? body.confirmCascade === true : !Object.hasOwn(body, 'confirmCascade'), 'Cascade confirmation belongs only to remote group deletion');
    check(Object.keys(body).length === (cascade ? 4 : 3), 'Use only the agreed delete body');
  }

  await login();
  const otherGroupId = await createGroup('本地移除验证组');
  await groupRow('产品参考图').click();
  await page.locator('#group-name').filter({ hasText: '产品参考图' }).waitFor();
  const firstGroupId = await page.locator('#group-id').innerText();

  await openCascade('产品参考图', 0, true);
  noDeletes(0);
  await final.evaluate((button) => button.click());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await ready();
  noDeletes(0);

  await openCascade('产品参考图', 0);
  await cancel.click();
  await dialog.waitFor({ state: 'hidden' });
  noDeletes(0);

  await openCascade('产品参考图', 0);
  await dialog.evaluate((element) => {
    element.close('confirm');
    element.showModal();
  });
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#delete-dialog').returnValue === '');
  await ready();
  noDeletes(0);

  await openCascade('产品参考图', 0);
  await groupRow('本地移除验证组').evaluate((button) => button.click());
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('#group-name').filter({ hasText: '本地移除验证组' }).waitFor();
  await openCascade('本地移除验证组', 0);
  await cancel.click();
  noDeletes(0);

  await groupRow('产品参考图').click();
  await openCascade('产品参考图', 0);
  check((await page.request.post(`${url.origin}/api/auth/sign-out`, { data: {} })).ok(), 'Switch fixture account context');
  await final.click();
  await page.locator('#login-form').waitFor();
  await ready();
  noDeletes(0);
  await login();
  await groupRow('产品参考图').click();

  await openCascade('产品参考图', 0);
  await page.route(`**/groups/${firstGroupId}/delete`, (route) => route.abort(), { times: 1 });
  const requestLost = page.waitForEvent('requestfailed', { predicate: isDelete });
  await final.click();
  await requestLost;
  await ready();
  noDeletes(1);
  const interrupted = deletes.at(-1);
  await showNotice('NETWORK_RESULT_UNKNOWN');
  check(await groupRow('产品参考图').isVisible(), 'Keep group after a transport failure');

  await setCase('unsupported');
  await openCascade('产品参考图', 0);
  const rejected = await submit(final, true);
  verifyPayload(rejected, 'groups', firstGroupId, 'upstream', 1);
  check(rejected.body.requestId === interrupted.body.requestId, 'Use the same ID after a lost transport response');
  await showNotice('删除失败。 BODY_INVALID');
  check(await groupRow('产品参考图').isVisible(), 'Keep target on old backend rejection');

  await setCase('unknown');
  await openCascade('产品参考图', 0);
  const unknown = await submit(final);
  check(unknown.body.requestId === rejected.body.requestId, 'Reuse the ID for explicit retry of the same confirmed request');
  await showNotice('删除结果未知');
  const operationId = unknown.result.operation.operationId;
  const original = page.locator('#operations .operation-card').filter({ hasText: operationId });
  check((await original.innerText()).includes('结果未知'), 'Show the unknown operation and its query');
  check(await groupRow('产品参考图').isVisible() && await page.locator('#group-detail').isVisible(), 'Keep both list entry and detail until success');

  await groupRow('本地移除验证组').click();
  await setCase('invalid-local');
  await openGroupDelete();
  const localUnknown = await submit(first);
  verifyPayload(localUnknown, 'groups', otherGroupId, 'local', 1);
  check(localUnknown.body.requestId !== unknown.body.requestId, 'Use a different ID for another target or scope');
  await showNotice('删除结果未知');
  check(await groupRow('本地移除验证组').isVisible(), 'Keep local target on an unconfirmed HTTP 200');
  await setCase('succeeded');
  await openGroupDelete();
  const localSuccess = await submit(first);
  check(localSuccess.body.requestId === localUnknown.body.requestId, 'Reuse the local ID on manual retry');
  await showNotice('已完成本地移除');
  await groupRow('本地移除验证组').waitFor({ state: 'hidden' });

  await groupRow('产品参考图').click();
  await setCase('unknown');
  await openCascade('产品参考图', 0);
  const retry = await submit(final);
  check(retry.body.requestId === unknown.body.requestId, 'An intervening deletion preserves the earlier request ID');
  await setCase('succeeded');
  const beforeQuery = deletes.length;
  const query = page.waitForRequest((request) => request.method() === 'GET' && new URL(request.url()).pathname.endsWith(`/operations/${operationId}`));
  await original.getByRole('button', { name: '查询原操作' }).click();
  await query;
  await showNotice('远程删除已完成');
  await groupRow('产品参考图').waitFor({ state: 'hidden' });
  await page.locator('#group-detail').waitFor({ state: 'hidden' });
  noDeletes(beforeQuery);

  const finalGroupId = await createGroup('含本地素材验证组');
  await page.locator('#source-asset-id').fill('b7913c53-4da8-4d75-b489-0bd5daa59041');
  await page.locator('#register-form button').click();
  const item = page.locator('#materials article');
  await item.waitFor();
  const itemId = await item.locator('.mono').first().innerText();

  await setCase('failed');
  await openCascade('含本地素材验证组', 1);
  const failed = await submit(final);
  verifyPayload(failed, 'groups', finalGroupId, 'upstream', 1);
  await showNotice('删除失败。 PROVIDER_RESOURCE_FORBIDDEN');
  check(await item.isVisible(), 'Keep children on a failed group operation');

  await openGroupDelete();
  const nonEmptyLocal = await submit(first);
  verifyPayload(nonEmptyLocal, 'groups', finalGroupId, 'local', 1);
  check(nonEmptyLocal.body.requestId !== failed.body.requestId, 'Different scopes on the same group require different IDs');
  await showNotice('删除失败。 RESOURCE_IN_USE');

  await item.getByRole('button', { name: '移除…' }).click();
  check(await local.isChecked(), 'Single material defaults to local');
  await upstream.check();
  const failedItem = await submit(first);
  verifyPayload(failedItem, 'items', itemId, 'upstream', 1);
  await showNotice('删除失败。 PROVIDER_RESOURCE_FORBIDDEN');
  check(await item.isVisible(), 'Keep failed single material');

  await item.getByRole('button', { name: '移除…' }).click();
  const localItem = await submit(first);
  verifyPayload(localItem, 'items', itemId, 'local', 1);
  await showNotice('已完成本地移除');
  await item.waitFor({ state: 'hidden' });

  await page.locator('#rename-name').fill('更新后的验证组');
  await page.locator('#rename-form button').click();
  await page.locator('#group-name').filter({ hasText: '更新后的验证组' }).waitFor();
  await setCase('succeeded');
  await openCascade('更新后的验证组', 0);
  const success = await submit(final);
  verifyPayload(success, 'groups', finalGroupId, 'upstream', 2);
  check(success.body.requestId !== failed.body.requestId, 'A new group revision requires a new request ID');
  await showNotice('远程删除已完成');
  await groupRow('更新后的验证组').waitFor({ state: 'hidden' });

  for (const read of ['list', 'detail']) {
    const name = read === 'list' ? '迟到列表验证组' : '迟到详情验证组';
    const id = await createGroup(name);
    await setCase('deleting');
    await openCascade(name, 0);
    const pending = await submit(final);
    check(pending.result.operation.state === 'deleting' && pending.result.operation.pollAfterMs > 0, 'Start a polled deletion');
    await showNotice('删除尚未完成');

    let received;
    let release;
    const captured = new Promise((resolve) => { received = resolve; });
    const hold = new Promise((resolve) => { release = resolve; });
    const path = read === 'list' ? '/api/v1/materials/groups' : `/api/v1/materials/groups/${id}`;
    await page.route((requestUrl) => requestUrl.pathname === path, async (route) => {
      const response = await route.fetch();
      received(await response.json());
      await hold;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      const trigger = read === 'list' ? page.locator('#reload-groups') : groupRow(name);
      await trigger.click();
      const snapshot = await captured;
      check(read === 'list' ? snapshot.items.some((group) => group.groupId === id) : snapshot.groupId === id, `Capture the pre-deletion ${read} response`);
      await setCase('succeeded');
      await groupRow(name).waitFor({ state: 'hidden' });
      await page.locator('#group-detail').waitFor({ state: 'hidden' });
      await showNotice('远程删除已完成');
    } finally {
      release();
    }
    await ready();
    check(!await groupRow(name).isVisible() && !await page.locator('#group-detail').isVisible(), `A stale ${read} response must not resurrect the deleted group`);
  }
  check(pageErrors.length === 0, `Unexpected browser errors ${pageErrors.join(', ')}`);

  return { outcome: 'passed', deletePosts: deletes.length, cancellations: 'zero POST', queryOriginal: 'GET only', delayedReads: 'group list and detail' };
}
