import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Btn, Select, TemporalInput } from '@zoer/plugin-ui/controls';
import reference from '../../data/bc-bid-filter-reference.json';
import currentTypes from '../../data/bc-bid-current-types.json';
import historical from '../../data/bc-bid-historical-types.json';
import { host } from '../bridge';
import { sql } from './display';
import { TAXONOMY_ACTIVE_KEY, taxonomyNodesQuery, taxonomyFilter, parseTaxonomyFilter } from './taxonomy-contract';
import { METADATA_FILTER_KEYS } from './metadata-filter';
import { uniqueStatuses } from './browse-saved';
/** "Any industry category", but acronyms stay as written ("Any BC Bid region", "Any historical GSIN code"). */
const anyName = (name: string) => /^[A-Z]{2}/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1);
const facets = {region:"coalesce(json_extract(data,'$.region'),json_extract(data,'$.issuingLocation'),'')",category:"coalesce(json_extract(data,'$.category'),json_extract(data,'$.classification'),'')",buyer:"coalesce(json_extract(data,'$.issuedBy'),json_extract(data,'$.issuingOrganization'),'')",supplier:"coalesce(json_extract(data,'$.successfulSupplier'),'')",status:"coalesce(json_extract(data,'$.status'),'')",opportunityType:"coalesce(json_extract(data,'$.type'),json_extract(data,'$.opportunityType'),'')"};
/** Page the complete saved inventory; a partial first page must never masquerade as all options. */
export async function metadataOptions() {
  const out: Record<string, [string,string][]> = {};
  await Promise.all(Object.entries(facets).map(async ([key,expression]) => {
    out[key]=[];
    for (let offset=0;;offset+=200) {
      if(offset>=50000) throw Error('The filter inventory is too large; use a narrower source inventory.');
      const rows=await sql(`SELECT ${expression} AS value FROM records WHERE kind IN ('opportunity','award') GROUP BY ${expression} ORDER BY value LIMIT 200 OFFSET ?`,[offset]);
      out[key].push(...rows.filter(r=>r.value).map(r=>[String(r.value),String(r.value)] as [string,string]));
      if(rows.length<200) break;
    }
  }));
  for (const [key,scheme] of [['gsin','GSIN'],['historicalType','BCBID-historical-type']]) {
    out[key]=[];
    for(let after='';;) {
      const rows=await sql("SELECT id,title,json_extract(data,'$.code') AS code FROM records WHERE kind='reference-term' AND json_extract(data,'$.scheme')=? AND id>? ORDER BY id LIMIT 200",[scheme,after]);
      out[key].push(...rows.map(r=>[String(r.id),`${r.code ? r.code+' · ' : ''}${r.title}`] as [string,string]));
      if(rows.length<200) break;
      after=String(rows[rows.length-1].id);
    }
  }
  return out;
}
function CommodityPicker({value,onChange}:{value:string;onChange:(v:string)=>void}) {
  const selected=parseTaxonomyFilter(value),[code,setCode]=useState(''),[search,setSearch]=useState(''),[after,setAfter]=useState('');
  const active=useQuery({queryKey:['catalog','taxonomy-active'],queryFn:async()=> { const active=(await host('catalog.workspace',{keys:[TAXONOMY_ACTIVE_KEY]})).entries.find((e:any)=>e.key===TAXONOMY_ACTIVE_KEY)?.value; return active?.releaseId ? (await host('catalog.read',{ids:[active.releaseId]})).records[0]?.data : null; }});
  const version=active.data?.version;
  const nodes=useQuery({queryKey:['catalog','filter-commodities',version,code,search,after],enabled:!!version,queryFn:()=>{const q=taxonomyNodesQuery(version,code,search,after);return sql(q.statement,q.parameters);}});
  const rows=(nodes.data??[]).slice(0,50);
  return <section className="pc-commodity-filter" aria-label="UNSPSC filter"><h4>UNSPSC commodity and hierarchy</h4>{value && <p>{selected?`${selected.code} and descendants · ${selected.version}`:value} <Btn size="sm" variant="ghost" onClick={()=>onChange('')}>Clear commodity</Btn></p>}
    <input aria-label="Search UNSPSC codes or titles" placeholder="Search code or title" value={search} onChange={e=>{setSearch(e.target.value);setAfter('');}} />
    {code && <Btn size="sm" onClick={()=>{setCode('');setAfter('');}}>All segments</Btn>}
    {nodes.isError && <p role="alert">{(nodes.error as Error).message}</p>}
    <div style={{maxHeight:220,overflowY:'auto'}}>{rows.map((r:any)=>{const t=typeof r.data==='string'?JSON.parse(r.data):r.data;return <div className="pc-commodity-row" key={r.id}><Btn className="pc-commodity-choice" size="sm" variant="ghost" onClick={()=>onChange(taxonomyFilter(version,t.code))}>{t.code} · {t.title}</Btn>{t.level!=='commodity' && <Btn size="sm" aria-label={`Browse ${t.title}`} onClick={()=>{setCode(t.code);setSearch('');setAfter('');}}>Browse</Btn>}</div>;})}</div>
    {(nodes.data?.length??0)>50 && <Btn size="sm" onClick={()=>setAfter(String(rows[rows.length-1].id))}>More commodities</Btn>}
    {!version && <p>Activate the imported UNSPSC release to browse commodities.</p>}
  </section>;
}
/** Filters from the "More filters" disclosure: overlapping, historical and classification fields. One active opens it. */
export const ADVANCED_FILTER_KEYS = ['officialRegion', 'region', 'industryCategory', 'category', 'opportunityType', 'historicalType', 'gsin', 'status', 'supplier', 'classification'] as const;
export const advancedFilterCount = (params: URLSearchParams) => ADVANCED_FILTER_KEYS.filter(key => !!params.get(key)).length;
function useMetadataSelect(params: URLSearchParams, filter: (v: Record<string, string>) => void) {
  const options=useQuery({queryKey:['catalog','metadata-filter-options'],queryFn:metadataOptions,staleTime:30000});
  const select=(key:string,name:string,values:[string,string][],missing=false)=>{
    const raw=params.get(key)||'',items=[...values];
    // A link may spell a source status in another case; show it as the option it matches.
    const value=items.some(([v])=>v===raw)?raw:key==='status'?items.find(([v])=>v.toLowerCase()===raw.toLowerCase())?.[0]??raw:raw;
    if(value && value!=='__missing__' && !items.some(([v])=>v===value)) items.unshift([value,value]);
    return <label key={key}><span>{name}</span><Select aria-label={`Filter ${name}`} value={value} onChange={e=>filter({[key]:e.target.value})}><option value="">Any {anyName(name)}</option>{missing && <option value="__missing__">Not captured / not published</option>}{items.map(([v,text])=><option key={v} value={v}>{text}</option>)}</Select></label>;
  };
  return { options, select };
}
/** The everyday source fields: opportunity type, buyer and the issue/closing date ranges. */
export function MetadataFilters({params,filter}:{params:URLSearchParams;filter:(v:Record<string,string>)=>void}) {
  const { options, select } = useMetadataSelect(params, filter);
  return <section className="pc-facets" aria-label="Notice details"><h3>Notice details</h3>
    {options.isError && <p role="alert">{(options.error as Error).message}</p>}
    <div className="pc-extra-fields">
      {select('currentType','Opportunity type',currentTypes.types.map(t=>[t.code,t.title]))}
      {select('buyer','Buyer / organization',options.data?.buyer??[])}
      {METADATA_FILTER_KEYS.filter(k=>/^(issue|closing)(From|To)$/.test(k)).map(k=><label key={k}><span>{k.startsWith('issue')?'Issue':'Closing'} date {k.endsWith('From')?'minimum':'maximum'}</span><TemporalInput type="date" aria-label={`Filter ${k}`} value={params.get(k)||''} onInput={e=>filter({[k]:e.currentTarget.value})} onChange={e=>filter({[k]:e.target.value})} /></label>)}
    </div>
  </section>;
}
/**
 * "More filters": fields that overlap the everyday ones (BC Bid region vs saved location, industry vs saved category,
 * notice subtype), historical BC Bid codes, the raw source status and the UNSPSC tree. Supplier is offered only when
 * the list includes awards (only awards name a supplier) or a link already set one. Collapsed until one is active.
 */
export function AdvancedMetadataFilters({params,filter,awards}:{params:URLSearchParams;filter:(v:Record<string,string>)=>void;awards:boolean}) {
  const active = advancedFilterCount(params) > 0;
  const [open, setOpen] = useState(active);
  useEffect(() => { if (active) setOpen(true); }, [active]);
  const { options, select } = useMetadataSelect(params, filter);
  const categories=[...new Set([...reference.industryCategories.map(t=>t.title),...(options.data?.category??[]).map(([v])=>v)])].sort().map(v=>[v,v] as [string,string]);
  const types=new Map(historical.types.map(t=>[`reference-term:BCBID:historical-type:${t.code}`,`${t.code} · ${t.title}`])); for(const [v,t] of options.data?.historicalType??[]) types.set(v,t);
  return <details className="pc-advanced-filters" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary data-zoer-disclosure="">More filters{active ? ` · ${advancedFilterCount(params)} active` : ''}</summary>
    <section aria-label="Source metadata filters"><p className="procurement-coverage">Regions, categories, types and statuses as each source publishes them, plus BC Bid's historical codes. Filters apply to the entire saved table; missing source metadata stays unknown. Place (above) comes from the buyer's address and is separate from official BC Bid regions.</p>
      {options.isError && <p role="alert">{(options.error as Error).message}</p>}
      {options.isPending && open && <p>Reading saved filter values…</p>}
      <div className="pc-extra-fields">
        {select('officialRegion','BC Bid region',reference.regions.map(t=>[t.code,`${t.title} · ${t.level.replace(/-/g,' ')} · ${t.code}`]),true)}
        {select('region','Saved location',options.data?.region??[])}
        {select('industryCategory','Industry category',reference.industryCategories.map(t=>[t.title,t.title]))}
        {select('category','Saved category',categories,true)}
        {select('opportunityType','Notice subtype',options.data?.opportunityType??[],true)}
        {select('historicalType','Historical opportunity type',[...types],true)}
        {select('gsin','Historical GSIN code',options.data?.gsin??[])}
        {select('status','Source status',uniqueStatuses(options.data?.status??[]),true)}
        {(awards || !!params.get('supplier')) && select('supplier','Supplier',options.data?.supplier??[])}
      </div>
      {open && <CommodityPicker value={params.get('classification')||''} onChange={v=>filter({classification:v})}/>}
    </section>
  </details>;
}
