import '.env/config';
import { fetchPrecipitation } from '/weathernext.js';

console.log(await fetchPrecipitation({ lat: 40.7, lng: -74.0 }, 24));