import type { OperationArguments, OperationResults } from "../lib/authority-foundation-contracts";
import type { MatchRow } from "../lib/cricket/match-types";
import type { TournamentRow } from "../lib/cricket/tournament-types";
import { uid } from "./protocol-conformance";
export const tournament:TournamentRow = {
  id:uid(1),created_by:uid(4),created_at:"2026-01-01",name:"Test",short_name:null,primary_color:"#fff",accent_color:"#000",logo_url:null,
  overs:10,balls_per_over:6,players_per_team:11,rules:{},points_win:2,points_tie:1,points_loss:0,points_no_result:1,
  location:null,description:null,start_date:null,end_date:null,competition_format:"league",ranking_rule:"nrr",
  platform_archived:false,platform_deleted_at:null,platform_disabled:false,platform_hidden:false,
};
export const match:MatchRow={
  id:uid(10),tournament_id:uid(1),created_by:uid(4),created_at:"2026-01-01",updated_at:"2026-01-01",name:"Test",live:{},match_date:null,
  balls_per_over:6,overs:10,players_per_team:11,result:null,rules:{},scheduled_time:null,score_revision:0,status:"scheduled",
  team_a:"A",team_b:"B",team_a_id:uid(11),team_b_id:uid(12),team_a_players:[],team_b_players:[],tie_break_toss_winner:null,toss_decision:null,toss_winner:null,venue:null,
  platform_archived:false,platform_deleted_at:null,platform_disabled:false,platform_hidden:false,
};
const configuration={name:"Test",short_name:null,primary_color:"#fff",accent_color:"#000",logo_url:null,overs:10,balls_per_over:6,players_per_team:11,rules:{},points_win:2,points_tie:1,points_loss:0};
const team={name:"A",short_name:null,color:"red",logo_url:null,players:[],captain:null,vice_captain:null};
const manual={created_by:uid(4),tournament_id:uid(1),team_a_id:uid(11),team_b_id:uid(12),name:"Test",team_a:"A",team_b:"B",team_a_players:[],team_b_players:[],players_per_team:11,overs:10,balls_per_over:6,rules:{},match_date:null,scheduled_time:null,venue:null};
export const playoffContext={tournament,teams:[],groups:[],matches:[],deliveries:[],playoff:null,token:"t"};
export const args = {
  createTournament:[{...configuration,created_by:uid(4)}],updateTournamentConfiguration:[uid(1),configuration],
  createTeam:[{...team,tournament_id:uid(1)}],updateTeam:[uid(1),uid(11),team],deleteTeam:[uid(1),uid(11)],
  createGroup:[{tournament_id:uid(1),name:"G",team_ids:[]}],updateGroup:[uid(1),uid(13),{name:"G",team_ids:[]}],deleteGroup:[uid(1),uid(13)],
  createManualFixture:[manual],editScheduledFixture:[uid(10),0,{match_date:null,scheduled_time:null,venue:null}],deleteScheduledFixture:[uid(10)],assignFixtureScorer:[uid(10),"a@b.test"],
  saveGeneratedFixtures:[{token:"t",group:{id:uid(13),name:"G",team_ids:[]},tournament:{id:uid(1),players_per_team:11},teams:[],matches:[]},"round_robin",1,[],uid(3)],
  savePlayoffDraw:[uid(1),{format:"single",seeds:[],nodes:[],decisions:{}},false,"t"],decidePlayoffTie:[uid(1),"final",uid(11),"drawn lots","t"],syncPlayoffs:[playoffContext],
  publishMatchAward:[uid(10),0],setTournamentPresentation:[uid(1),true,8],applyScoreOperation:[uid(10),0,{id:uid(3),kind:"state",delivery:null,patch:{live:{innings:1}},reason:""}],
} satisfies {[K in keyof OperationArguments]:OperationArguments[K]};
export const results = {
  createTournament:{id:uid(1)},updateTournamentConfiguration:{id:uid(1)},createTeam:{id:uid(11)},updateTeam:{id:uid(11)},deleteTeam:{id:uid(11)},
  createGroup:uid(13),updateGroup:uid(13),deleteGroup:{id:uid(13)},createManualFixture:{id:uid(10)},editScheduledFixture:undefined,deleteScheduledFixture:undefined,assignFixtureScorer:undefined,
  saveGeneratedFixtures:[uid(10)],savePlayoffDraw:undefined,decidePlayoffTie:undefined,syncPlayoffs:2,publishMatchAward:null,setTournamentPresentation:undefined,applyScoreOperation:{match,deliveries:[]},
} satisfies {[K in keyof OperationResults]:OperationResults[K]};
