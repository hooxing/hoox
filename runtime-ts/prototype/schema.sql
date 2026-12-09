revoke create on schema public from public;
create table members (tenant text, actor text, primary key(tenant,actor));
insert into members values ('A','alice'),('A','alex'),('B','bob');
create table releases (id text primary key, capability text not null);
create table threads (id uuid primary key, tenant text not null, actor text not null, key text not null, digest text not null,
 unique(tenant,actor,key),unique(tenant,actor,id),foreign key(tenant,actor) references members);
create table objects (id uuid primary key, tenant text not null, actor text not null, key text not null, digest text not null,
 state text not null check(state in ('staged','live','retired')), expires timestamptz default now()+interval '1 hour',
 unique(tenant,actor,key),unique(tenant,actor,id),foreign key(tenant,actor) references members);
create table runs (id uuid primary key, tenant text not null,actor text not null,thread uuid not null,input uuid not null,
 key text not null,digest text not null,message text not null,release text not null references releases,cap_hash text not null,
 step text not null default 'model', gen int not null default 0, created timestamptz default clock_timestamp(),
 model_sent boolean not null default false, tool_sent boolean not null default false, decision jsonb,receipt jsonb,
 call_id uuid not null unique default gen_random_uuid(), output uuid, final_text text, emitted int not null default 0,
 mode text not null, model_mode text not null, unique(tenant,actor,thread,key),unique(tenant,actor,id),
 foreign key(tenant,actor,thread) references threads(tenant,actor,id),foreign key(tenant,actor,input) references objects(tenant,actor,id),
 foreign key(tenant,actor,output) references objects(tenant,actor,id));
create table events (run uuid,tenant text,actor text,seq int,type text, payload jsonb, primary key(run,seq),
 foreign key(tenant,actor,run) references runs(tenant,actor,id));
create function visible(t text,a text) returns boolean language sql stable as $$
 select t=current_setting('app.tenant',true) and a=current_setting('app.actor',true)
 and exists(select from members where tenant=t and actor=a)
$$;
grant select on members,releases to proto_api,proto_worker;
do $$ declare t text; begin
 foreach t in array array['threads','objects','runs','events'] loop
 execute format('alter table %I enable row level security',t);
 execute format('alter table %I force row level security',t);
 execute format('create policy scoped on %I using (visible(tenant,actor)) with check (visible(tenant,actor))',t);
 end loop;
end $$;
grant select,insert on threads,runs to proto_api;
grant select on events to proto_api;
grant select,insert,update on objects to proto_api,proto_worker;
grant select,update on runs to proto_worker;
grant select,insert on events to proto_worker;
grant select on threads to proto_worker;
create function heads() returns table(id uuid, tenant text, actor text, thread uuid) language sql
security definer set search_path=pg_catalog, public as $$
 select h.id,h.tenant,h.actor,h.thread from
 (select distinct on (r.thread) r.* from public.runs r where step <> 'done' order by r.thread,r.created,r.id) h
 where h.step <> 'unknown' order by h.created
$$;
revoke all on function heads() from public;
grant execute on function heads() to proto_worker;
alter table members enable row level security;
alter table members force row level security;
create policy self on members using (tenant=current_setting('app.tenant',true) and actor=current_setting('app.actor',true));
-- 只有未引用且到期的暂存对象可退休。重复清除已退休代号可收敛迟到的 PUT。
create function garbage() returns table(id uuid,tenant text,actor text) language sql
security definer set search_path=pg_catalog,public as $$
 select o.id,o.tenant,o.actor from public.objects o where o.state <> 'live' and o.expires<now()
 and not exists(select from public.runs r where o.key='output:'||r.id::text and r.step not in ('done','unknown'))
 order by o.expires limit 32
$$;
revoke all on function garbage() from public;
grant execute on function garbage() to proto_worker;
