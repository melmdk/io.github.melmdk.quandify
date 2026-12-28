'use strict';

import { QuandifyDevice } from '../../lib/device';

module.exports = class extends QuandifyDevice {

  kind = 'secure' as const;

};
