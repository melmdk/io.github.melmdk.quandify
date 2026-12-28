'use strict';

import { QuandifyDriver } from '../../lib/driver';

module.exports = class extends QuandifyDriver {

  kind = 'secure' as const;

};
