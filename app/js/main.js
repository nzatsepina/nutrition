// The page as it is served: the household's data from the server.
import { run } from './boot.js';
import { apiSource } from './source.js';

run(apiSource());
