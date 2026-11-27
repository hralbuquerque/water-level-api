import { BigQuery } from 'google-cloud/bigquery';

const TABLE = '${process.env.WN_PROJECT}.${process.env.WN_DATASET}.weathernext_3_0_0_0p1deg';
const 

const bq = new BigQuery({ projectId: process.env.WN_PROJECT });

const [rows] = await bq.query({
    query: SQL,
    params: { init, lat, lng, radius: CELL_RADIUS_M, hours },
    types: { },
    maximumBytesBilled: '2000000000'
})