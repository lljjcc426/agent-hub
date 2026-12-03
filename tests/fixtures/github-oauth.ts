import {randomUUID} from 'node:crypto'
import type {Runtime} from '../../src/runtime.ts'
import {managedConnections,managedSecrets,prepareManagedConfig} from '../../src/managed-config.ts'

export const fixtureGithubClient={clientId:'fixture-github',clientSecret:'test-client-secret'}

export async function connectFixtureGithub(host:Runtime,token:string,principal='owner'){
  host.github.oauth.configure(fixtureGithubClient)
  return host.github.completeOAuth(principal,fixtureGithubClient.clientId,{accessToken:token,scopes:['repo']},()=>{})
}

/** Seed a verified credential for tests that only stub GitHub data-plane requests. */
export function seedGithubGrant(host:Runtime,account:string,token:string,principal='owner',id:string=randomUUID()){
  host.github.oauth.configure(fixtureGithubClient)
  const key='AGENTHUB_SETUP_GITHUB_ACCESS_OAUTH_'+id.replaceAll('-','').toUpperCase()
  const state=host.config.stateDir
  const files=prepareManagedConfig(state,id,managedConnections(state),{...managedSecrets(state),[key]:token},true)
  host.store.put('github-access','current',{id,account,principal,clientId:fixtureGithubClient.clientId,source:'oauth',scopes:['repo'],tools:[],checkedAt:Date.now()})
  host.store.put('github-connection-change',id,{action:'connect',at:Date.now()})
  files.finish()
  return id
}
