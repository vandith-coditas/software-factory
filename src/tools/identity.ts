/** The author every factory commit carries. Set from config at startup and whenever the config changes. */
export interface GitIdentity { name: string; email: string }
let current: GitIdentity = { name: 'software-factory', email: 'factory@users.noreply.github.com' };
export const setGitIdentity = (i: GitIdentity): void => { current = { name: i.name, email: i.email }; };
export const getGitIdentity = (): GitIdentity => current;
/** git -c flags that set author and committer. Values are passed as one argv entry each, never through a shell. */
export const identityArgs = (): string[] => ['-c', `user.name=${current.name}`, '-c', `user.email=${current.email}`];
