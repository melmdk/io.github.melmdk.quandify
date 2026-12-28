'use strict';

import { QuandifyDriver } from '../../lib/driver';

module.exports = class extends QuandifyDriver {

  kind = 'meter' as const;

};
